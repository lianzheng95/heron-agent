export {};

declare global {
  interface Window {
    /** Injected by desktop/preload.cjs when the UI runs inside the desktop app. */
    heronDesktop?: {
      isDesktop: boolean;
      platform: string;
      versions: { electron: string; node: string; chrome: string };
      saveDownload?: (filename: string, data: ArrayBuffer) => Promise<string>;
    };
  }
}
