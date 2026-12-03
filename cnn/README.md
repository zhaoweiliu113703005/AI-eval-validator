# Expression CNN

Our own facial-expression model for the live analysis panel. It is trained once in Google Colab
and then runs **in the user's browser** (onnxruntime-web). Camera frames are never uploaded.

## Pipeline

```
camera frame ──► face detection (MediaPipe, in browser) ──► crop face, grayscale, 48x48
             ──► expression CNN (ONNX, in browser) ──► 8 expression probabilities (v1: 7)
             ──► "tension" score, compared with the user's own warm-up baseline
```

## Train it (free, ~30 minutes)

1. Open `train_expression_cnn.ipynb` in Google Colab (File → Upload notebook).
2. Runtime → Change runtime type → **T4 GPU**.
3. Runtime → **Run all**. The dataset (FER2013 from Kaggle) downloads automatically;
   if Kaggle asks for credentials, follow the note in step 2 of the notebook.
4. The last cell downloads three files. Put the first two in the website repo under `models/`:
   - `expression_cnn.onnx` — the model (~5 MB)
   - `expression_labels.json` — labels, preprocessing, test accuracy
   - `confusion_matrix.png` — for the report

## v2: FERPlus labels (`train_expression_cnn_ferplus.ipynb`)

Same images and same model, but trained on **FERPlus** labels (Microsoft re-labeled every FER2013 image
with 10 voters, MIT license). Cleaner labels, 8 expressions (adds *contempt*), trained on the vote
distribution. The output files have the same names as v1, so just replace the two files in `models/`.
Its test accuracy is measured against the cleaner FERPlus labels, so it is not directly comparable with v1.
If Kaggle refuses the download, open the FER2013 competition page once and accept its rules (see the notebook).

**The website now uses v2.** Result (FERPlus test set, majority-vote labels, see `confusion_matrix_ferplus.png`):

| | |
|---|---|
| Test accuracy | 82.2%, **82.4%** with mirror averaging |
| Strong classes | happy 0.93, surprise 0.88, neutral 0.87, angry 0.82 |
| Weak classes | sad 0.58 (often → neutral), fear 0.35 (often → surprise), disgust 0.17 (often → angry), contempt 0.00 (→ neutral / angry) |
| Output | `logits`: `[batch, 8]`, labels in `expression_labels.json` |

Disgust, fear and contempt have very few training images in FERPlus, so they are rarely predicted on their own.
The tension score adds up all negative classes (angry, disgust, fear, sad, contempt), so confusion *between*
negative classes (e.g. disgust → angry) does not change it. The v1 model files are kept outside the repo as a backup.

## Model (v1)

| | |
|---|---|
| Dataset | FER2013: 35,887 grayscale 48x48 faces, 7 labels (angry, disgust, fear, happy, neutral, sad, surprise) |
| Architecture | 4 conv blocks (32→64→128→256 channels, 2× conv3x3 + BatchNorm + ReLU, max-pool, dropout), global average pooling, 2 dense layers |
| Size | ~1.2M parameters, ~5 MB ONNX |
| Training | AdamW, one-cycle LR, label smoothing 0.1, class-weighted loss (FER2013 is imbalanced), light augmentation, 40 epochs |
| Expected accuracy | ~63–67% on the FER2013 test set (human agreement on this dataset is ~65%) |
| Input | `input`: float32 `[batch, 1, 48, 48]`, `x = (pixel/255 − 0.5) / 0.5` |
| Output | `logits`: `[batch, 7]`, apply softmax |

## How the website should use it

- Run the model a few times per second, not on every frame, and average over ~1 s to smooth out noise.
- Do not show "you are afraid". Use the probabilities only as a **relative tension signal**:
  compare against the user's own warm-up (first ~30 s) and combine with heart rate and speaking pace.
- Expression is not emotion. FER2013 has known demographic and lighting biases, so the report should
  describe changes ("your expression looked tenser on question 3"), not diagnose feelings.
