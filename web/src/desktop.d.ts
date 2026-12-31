export {};

declare global {
  interface DesktopUpdateProgress {
    received: number;
    /** 0 when the server did not report a size. */
    total: number;
    done?: boolean;
  }

  /**
   * Installer handoff. The renderer only names the version: the main process
   * resolves URL + SHA-256 from the local server, and `install()` runs only the
   * file it verified itself.
   */
  interface DesktopUpdates {
    info(): Promise<{
      packaged: boolean;
      platform: string;
      version: string;
      updatesDir: string;
      feedUrl: string;
      downloaded: { version: string; path: string; sha256: string } | null;
    } | null>;
    download(payload: { version: string }): Promise<{
      path: string;
      bytes: number;
      sha256: string;
      filename: string;
      version: string;
    }>;
    cancel(): Promise<boolean>;
    install(): Promise<boolean>;
    openRelease(url: string): Promise<boolean>;
    onProgress(callback: (progress: DesktopUpdateProgress) => void): () => void;
  }

  interface Window {
    /** Injected by desktop/preload.cjs when the UI runs inside the desktop app. */
    heronDesktop?: {
      isDesktop: boolean;
      skydive?: (input: Record<string,unknown>) => Promise<import("./SkydivePanel").SkyView | undefined>;
      platform: string;
      versions: { electron: string; node: string; chrome: string };
      saveDownload?: (filename: string, data: ArrayBuffer) => Promise<string>;
      pickDirectory?: (initialPath?: string) => Promise<string | null>;
      openPath?: (targetPath: string) => Promise<string>;
      notify?: (title: string, body: string) => Promise<boolean>;
      showMainWindow?: () => Promise<boolean>;
      /**
       * Renderer-owned window controls for the frameless main window. Present only
       * inside the desktop shell; the browser build leaves this undefined so the
       * topbar hides the minimize / maximize / close cluster.
       */
      windowControls?: {
        minimize(): Promise<boolean>;
        /** Returns whether the window is maximized after the toggle. */
        toggleMaximize(): Promise<boolean>;
        close(): Promise<boolean>;
        isMaximized(): Promise<boolean>;
        getState(): Promise<{ maximized: boolean; fullScreen: boolean; platform: string }>;
        onStateChange(
          callback: (state: { maximized: boolean; fullScreen: boolean; platform: string }) => void,
        ): () => void;
      };
      /** Installer handoff; release detection itself lives in the local server. */
      updates?: DesktopUpdates;
      togglePetWindow?: (visible?: boolean) => Promise<boolean>;
      getPetVisible?: () => Promise<boolean>;
      movePetBy?: (dx: number, dy: number) => Promise<boolean>;
      setPetIgnoreMouse?: (ignore: boolean) => Promise<boolean>;
      /** Pops the native pet right-click menu (chat / avatar / main window / hide). */
      showPetContextMenu?: () => Promise<boolean>;
      /** Subscribes to commands sent from the native pet menu; returns an unsubscribe fn. */
      onPetCommand?: (callback: (command: "open-chat" | "open-studio" | string) => void) => () => void;
    };
  }
}
