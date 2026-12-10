// =====================================================================================================
// stt-worker.js: riconoscimento vocale (speech-to-text, cioè da voce a testo) dentro un Web Worker.
// Proprietario: Luca.
//
// Cosa fa questo file, in breve:
//   Il sito "AI Practice Coach" ascolta la risposta dell'utente al microfono e la trasforma in testo,
//   così il testo può essere mostrato a schermo e poi mandato all'AI per il feedback.
//   Il riconoscimento usa sherpa-onnx, una libreria open source, con un modello "Zipformer" in streaming
//   che capisce cinese e inglese (zh + en). "Streaming" vuol dire che il testo arriva poco a poco,
//   mentre la persona sta ancora parlando, e non solo alla fine.
//   La libreria è compilata in WebAssembly (WASM): codice C++ trasformato in un formato che il browser
//   può eseguire quasi alla velocità di un programma nativo. Tutto gira nel browser, nessun server.
//
// Che cos'è un Web Worker:
//   È un piccolo programma JavaScript che gira in parallelo alla pagina, su un altro "thread" (un'altra
//   linea di esecuzione). Non può toccare la pagina (niente DOM); parla con la pagina solo con messaggi
//   (postMessage per inviare, onmessage per ricevere).
//
// Perché proprio un worker:
//   Il caricatore WebAssembly di sherpa-onnx e MediaPipe (il rilevamento del volto sulla pagina) usano
//   tutti e due il nome globale "Module", quindi sulla pagina si sovrascriverebbero a vicenda.
//   Un worker ha le sue variabili globali separate, e in più la decodifica dell'audio (lavoro pesante)
//   resta fuori dal thread principale, che deve già analizzare la videocamera.
//
// Flusso principale:
//   1. La pagina (app.js) crea il worker e manda "init" con l'indirizzo dei dati del modello.
//   2. Il worker carica il runtime WASM e scarica il modello (~200 MB) da Hugging Face, mandando
//      messaggi "progress" alla pagina per la barra di avanzamento; alla fine manda "ready".
//   3. La pagina manda continuamente pezzetti di audio ("audio"); il worker li decodifica e risponde
//      con "result" (il testo finora, e se la frase è finita).
//   4. Quando inizia una nuova risposta, la pagina manda "reset".
//   5. Qualsiasi errore viene inoltrato alla pagina con un messaggio "error".
//
// Messaggi che arrivano dalla pagina:
//   { type: "init", dataUrl }                  carica il runtime; i 199 MB di dati del modello arrivano da dataUrl
//   { type: "audio", samples, rate, gen }      audio mono a 16 kHz in un Float32Array (array di numeri decimali)
//   { type: "reset" }                          comincia una nuova risposta
// Messaggi che mandiamo alla pagina:
//   { type: "progress", loaded, total } | { type: "ready" } | { type: "error", message }
//   { type: "result", text, endpoint, gen }    text = la frase finora; endpoint = la frase è appena finita (silenzio)
//
// "gen" (generazione) è un contatore scelto dalla pagina: il worker lo rimanda indietro uguale, così la
// pagina può riconoscere e scartare i risultati vecchi che appartengono a una risposta precedente.
//
// Nota: gli altri file nella cartella stt/ (sherpa-onnx-asr.js, sherpa-onnx-wasm-main-asr.js e il .wasm)
// sono codice generato da sherpa-onnx (di terze parti) e non vanno modificati a mano.
// =====================================================================================================

// Il riconoscitore (recognizer): l'oggetto di sherpa-onnx che trasforma l'audio in testo.
// Resta null finché il modello non è caricato; finché è null, l'audio in arrivo viene ignorato.
let rec = null;
// Lo "stream": la sessione di ascolto corrente. Tiene in memoria l'audio ricevuto e lo stato della
// decodifica. Viene creato al primo pezzo di audio e poi riutilizzato (con reset tra una frase e l'altra).
let stream = null;

// Hugging Face risponde 404 (non trovato) quando il Referer è una pagina *.workers.dev, quindi il modello
// viene scaricato senza Referer. (Il Referer è l'intestazione HTTP che dice al server da quale sito arriva
// la richiesta.)
// Il caricatore Emscripten (lo strumento che ha generato il codice WASM) chiama fetch() da solo, e noi non
// possiamo cambiare il suo codice; per questo sostituiamo fetch() per tutto il worker e aggiungiamo
// l'opzione referrerPolicy: "no-referrer" a ogni richiesta.
// plainFetch = il fetch originale del browser, salvato prima di sostituirlo.
const plainFetch = self.fetch.bind(self);
// Il nuovo fetch: stessi argomenti, ma con "no-referrer" come valore di base. Object.assign copia sopra
// le opzioni del chiamante (opts), quindi se il chiamante passa già un referrerPolicy, vince il suo.
self.fetch = (url, opts) => plainFetch(url, Object.assign({ referrerPolicy: "no-referrer" }, opts));

// Gli errori dentro il caricatore (per esempio un download fallito) devono arrivare alla pagina,
// altrimenti la pagina aspetterebbe "ready" per sempre.
// report(): trasforma un errore qualsiasi in testo semplice e lo manda alla pagina come { type: "error" }.
const report = (err) => postMessage({ type: "error", message: String((err && err.message) || err) });
// "unhandledrejection" = una Promise (operazione asincrona) è fallita e nessuno ha gestito l'errore.
self.addEventListener("unhandledrejection", (e) => report(e.reason));
// "error" = un errore normale non catturato da nessun try/catch dentro il worker.
self.addEventListener("error", (e) => report(e.message));

// Gestore dei messaggi: viene chiamato ogni volta che la pagina fa worker.postMessage(...).
// e.data è il messaggio vero e proprio; m.type dice che cosa vuole la pagina: "init", "audio" o "reset".
self.onmessage = (e) => {
  // Se il messaggio è vuoto usiamo un oggetto vuoto, così m.type non provoca errori.
  const m = e.data || {};
  // ---------- "init": carica il motore di riconoscimento e il modello ----------
  if (m.type === "init") {
    // Se Module esiste già, il caricamento è già partito: un secondo "init" viene ignorato.
    if (self.Module) return;
    // "Module" è l'oggetto di configurazione che il codice generato da Emscripten cerca nelle variabili
    // globali. Le funzioni qui sotto sono "callback": il caricatore le chiama al momento giusto.
    self.Module = {
      // locateFile: il caricatore chiede "dove trovo questo file?" e noi rispondiamo con l'indirizzo.
      // Il runtime (.wasm) sta accanto a questo file (prefisso vuoto = stessa cartella); i dati del modello
      // (.data) sono troppo grandi per Cloudflare e arrivano da dataUrl (Hugging Face).
      locateFile: (f) => (f.endsWith(".data") ? m.dataUrl : "") + f,
      // setStatus: il caricatore ci manda testi di stato come "Downloading data... (12345/199000000)".
      // Con una espressione regolare (regex, un modello per cercare nel testo) prendiamo i due numeri
      // tra parentesi: byte già scaricati e byte totali. Li mandiamo alla pagina per la barra di avanzamento.
      setStatus: (msg) => {
        const r = /\((\d+)\/(\d+)\)/.exec(msg || "");
        if (r) postMessage({ type: "progress", loaded: Number(r[1]), total: Number(r[2]) });
      },
      // onRuntimeInitialized: chiamata quando il WASM e i dati del modello sono pronti in memoria.
      onRuntimeInitialized: () => {
        try {
          // createOnlineRecognizer arriva da sherpa-onnx-asr.js. "Online" = riconoscimento in streaming.
          rec = createOnlineRecognizer(self.Module);   // configurazione di base = lo Zipformer zh-en incluso nel pacchetto
          // Avvisiamo la pagina: da adesso può mandare l'audio.
          postMessage({ type: "ready" });
        } catch (err) {
          // Se la creazione fallisce, la pagina deve saperlo (altrimenti aspetterebbe per sempre).
          postMessage({ type: "error", message: String((err && err.message) || err) });
        }
      },
      // onAbort: il runtime WASM si è fermato per un errore grave (per esempio memoria o download).
      onAbort: (why) => postMessage({ type: "error", message: "abort: " + why }),
    };
    try {
      // importScripts carica ed esegue altri file JavaScript dentro il worker (in ordine):
      //   sherpa-onnx-asr.js           = le funzioni comode di sherpa-onnx (es. createOnlineRecognizer)
      //   sherpa-onnx-wasm-main-asr.js = il caricatore Emscripten, che legge self.Module e avvia il WASM
      importScripts("sherpa-onnx-asr.js", "sherpa-onnx-wasm-main-asr.js");
    } catch (err) {
      // Per esempio: un file non si trova (404) o la rete non funziona.
      postMessage({ type: "error", message: String((err && err.message) || err) });
    }
  // ---------- "audio": un nuovo pezzetto di audio dal microfono ----------
  } else if (m.type === "audio") {
    // Il modello non è ancora pronto: buttiamo via questo pezzo di audio.
    if (!rec) return;
    try {
      // Al primo pezzo di audio creiamo lo stream (la sessione di ascolto).
      if (!stream) stream = rec.createStream();
      // Diamo l'audio allo stream: m.rate = frequenza di campionamento (16000 campioni al secondo),
      // m.samples = i campioni audio (Float32Array).
      stream.acceptWaveform(m.rate, m.samples);
      // Decodifichiamo finché c'è abbastanza audio nuovo da elaborare.
      while (rec.isReady(stream)) rec.decode(stream);
      // Il testo riconosciuto finora per la frase corrente (stringa vuota se non c'è niente).
      const text = rec.getResult(stream).text || "";
      const endpoint = rec.isEndpoint(stream);   // circa 1 s di silenzio: questa frase è definitiva
      // Se la frase è finita, azzeriamo lo stream: la prossima frase ripartirà da testo vuoto.
      // (La pagina ha già ricevuto il testo finale in questo stesso messaggio, qui sotto.)
      if (endpoint) rec.reset(stream);
      // Rimandiamo il risultato con lo stesso "gen" ricevuto, così la pagina sa a quale risposta appartiene.
      postMessage({ type: "result", text, endpoint, gen: m.gen });
    } catch (err) {
      postMessage({ type: "error", message: String((err && err.message) || err) });
    }
  // ---------- "reset": la pagina inizia una nuova risposta ----------
  } else if (m.type === "reset") {
    // Cancelliamo l'audio e il testo della frase in corso, così non finiscono nella risposta nuova.
    // (Se il modello o lo stream non esistono ancora, non c'è niente da azzerare.)
    if (rec && stream) rec.reset(stream);
  }
};
