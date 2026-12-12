/**
 * Contract between the suite shell and each office app's frontend module.
 *
 * Each `web/src/apps/office/<app>/index.tsx` exports two components:
 *   - `OfficeHome`   — the app's list / drive view;
 *   - `OfficeEditor` — the app's full-screen editor for one item id.
 *
 * The shell owns tab switching, URL state and toasts; apps own everything
 * inside their own surface. This is what keeps adding an app to the suite a
 * folder-sized change instead of a shell rewrite.
 */
import type { OfficeAppId, OfficeNotify } from "./types";

export interface OfficeHomeProps {
  onOpen: (id: string) => void;
  notify: OfficeNotify;
}

export interface OfficeEditorProps {
  id: string;
  onClose: () => void;
  notify: OfficeNotify;
}

/** Metadata each app module publishes for the shell (icon/tab labels come from capabilities too). */
export interface OfficeAppSurfaceMeta {
  id: OfficeAppId;
}
