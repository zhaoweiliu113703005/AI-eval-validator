// [AI Coach copy] Minimal stand-in for the original project's shared app state.
// music.js only reads app.settings (backend URL and the cloud demo password), so this module exposes the
// settings used by the coach (see SETTINGS in coach.js, which fills this object in).

export const app = { settings: {} };
