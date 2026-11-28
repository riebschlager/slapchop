// Window events that open global modals. The native menu (native.ts) and
// in-app buttons both dispatch these, the same pattern as
// `slapchop:show-export`, so neither needs a reference to the modal.

export const SHOW_LIBRARY_EVENT = 'slapchop:show-library';
export const SHOW_SETTINGS_EVENT = 'slapchop:show-settings';

export function showLibrary(): void {
  window.dispatchEvent(new CustomEvent(SHOW_LIBRARY_EVENT));
}

export function showSettings(): void {
  window.dispatchEvent(new CustomEvent(SHOW_SETTINGS_EVENT));
}
