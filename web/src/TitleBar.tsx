import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { HeronLockup } from "./HeronLockup";
import { IconChat, IconEvolve, IconInfo, IconTask } from "./LineIcons";

const MENU_ID = "heron-titlebar-menu";
const MENU_TRIGGER_ID = "heron-titlebar-menu-trigger";

interface DesktopWindowState {
  maximized: boolean;
  fullScreen: boolean;
  platform: string;
}

export interface TitleBarProps {
  /** Server/app version, shown in the About window. */
  appVersion?: string;
  /** True while at least one always-on automation is live (pulses the Heron beacon). */
  running?: boolean;
  /** Whether the left workspace rail is folded away. */
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  onNewTask: () => void;
  /** Opens the small About window. */
  onOpenAbout: () => void;
  /** Right-hand actions (notification bell). */
  children?: ReactNode;
  /** Centre slot (global search). */
  center?: ReactNode;
}

function Glyph({
  size = 16,
  strokeWidth = 1.6,
  children,
}: {
  size?: number;
  strokeWidth?: number;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Sidebar fold affordance: a window pane with a divider on the left. */
function IconSidebar({ size = 17 }: { size?: number }) {
  return (
    <Glyph size={size}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.4" />
      <path d="M9.5 4.5v15" />
    </Glyph>
  );
}

function IconMinimize() {
  return (
    <Glyph size={13} strokeWidth={1.5}>
      <path d="M5 12h14" />
    </Glyph>
  );
}

function IconMaximize({ maximized }: { maximized: boolean }) {
  return maximized ? (
    <Glyph size={13} strokeWidth={1.4}>
      <rect x="4.5" y="8.5" width="11" height="11" rx="1.4" />
      <path d="M8.5 8.5V6.5A1.5 1.5 0 0 1 10 5h8.5A1.5 1.5 0 0 1 20 6.5V15a1.5 1.5 0 0 1-1.5 1.5h-3.5" />
    </Glyph>
  ) : (
    <Glyph size={13} strokeWidth={1.4}>
      <rect x="5.5" y="5.5" width="13" height="13" rx="1.5" />
    </Glyph>
  );
}

function IconClose() {
  return (
    <Glyph size={13} strokeWidth={1.5}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </Glyph>
  );
}

/**
 * The window's only title bar. The desktop main window is frameless, so this
 * component owns everything a native caption normally would:
 *
 *   [mark + wordmark ▾] [rail fold]  …  [existing actions] [– ▢ ✕]
 *
 * The lockup itself is the app menu — clicking the brand is how you reach
 * 新会话 / 新任务 / 检查更新 / 关于. The mark alone (no wordmark) is what ships
 * as the application icon, so the icon and the titlebar read as one brand.
 *
 * The whole strip is a drag region; every interactive control opts out with
 * `-webkit-app-region: no-drag` in `styles/07-titlebar.css`.
 */
export function TitleBar({
  running = false,
  sidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  onNewTask,
  onOpenAbout,
  children,
  center,
}: TitleBarProps) {
  const controls = typeof window === "undefined" ? undefined : window.heronDesktop?.windowControls;
  const [menuOpen, setMenuOpen] = useState(false);
  const [windowState, setWindowState] = useState<DesktopWindowState>(() => ({
    maximized: false,
    fullScreen: false,
    platform: (typeof window !== "undefined" ? window.heronDesktop?.platform : undefined) ?? "web",
  }));
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // Native maximize / full-screen transitions are pushed from the main process;
  // read the initial state once and then follow the stream.
  useEffect(() => {
    if (!controls) return;
    let active = true;
    void controls
      .getState()
      .then((state) => {
        if (active) setWindowState(state);
      })
      .catch(() => undefined);
    const unsubscribe = controls.onStateChange((state) => {
      if (active) setWindowState(state);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [controls]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // Outside click and global Escape close the menu; opening it focuses the first
  // item so the whole menu can be driven from the keyboard.
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMenuOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const runMenuAction = (action: () => void) => () => {
    closeMenu();
    action();
  };

  const toggleMaximize = useCallback(() => {
    if (!controls) return;
    void controls
      .toggleMaximize()
      .then((maximized) => {
        setWindowState((current) => ({ ...current, maximized }));
      })
      .catch(() => undefined);
  }, [controls]);

  const handleTopbarDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (!controls) return;
    // Windows and macOS already translate a double click on a draggable region
    // into the native caption action (maximize / restore) and never dispatch a
    // DOM dblclick there. Driving the IPC again would maximise and immediately
    // restore, so only platforms without that native behaviour toggle here.
    if (windowState.platform === "win32" || windowState.platform === "darwin") return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button, input, textarea, select, a, [role='menu'], [role='menuitem']")) return;
    toggleMaximize();
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab") {
      closeMenu();
      return;
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    if (items.length === 0) return;
    const index = items.findIndex((item) => item === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[index === -1 ? 0 : (index + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[index <= 0 ? items.length - 1 : index - 1]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const maximizeLabel = windowState.maximized ? "向下还原" : "最大化";

  return (
    <header
      className={`topbar titlebar${menuOpen ? " is-menu-open" : ""}`}
      onDoubleClick={handleTopbarDoubleClick}
    >
      <div className="titlebar-left">
        <div className="titlebar-menu-anchor">
          <button
            ref={triggerRef}
            id={MENU_TRIGGER_ID}
            type="button"
            className={`titlebar-lockup-btn ${running ? "is-running" : ""}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={MENU_ID}
            aria-label="Heron 菜单"
            title="Heron — 新会话 / 新任务 / 检查更新 / 关于"
            onClick={() => setMenuOpen((open) => !open)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setMenuOpen(true);
              } else if (event.key === "Escape" && menuOpen) {
                event.preventDefault();
                closeMenu();
              }
            }}
          >
            <HeronLockup className="titlebar-lockup" height={26} />
          </button>

          {menuOpen && (
            <div
              id={MENU_ID}
              ref={menuRef}
              className="titlebar-menu"
              role="menu"
              aria-labelledby={MENU_TRIGGER_ID}
              onKeyDown={handleMenuKeyDown}
            >
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="titlebar-menu-item"
                onClick={runMenuAction(onNewChat)}
              >
                <IconChat size={16} />
                <span>新会话</span>
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="titlebar-menu-item"
                onClick={runMenuAction(onNewTask)}
              >
                <IconTask size={16} />
                <span>新任务</span>
              </button>
              <div className="titlebar-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="titlebar-menu-item"
                title="向桌面端发送检查更新请求"
                onClick={() => {
                  closeMenu();
                  window.dispatchEvent(new CustomEvent("heron:check-updates"));
                }}
              >
                <IconEvolve size={16} />
                <span>检查更新</span>
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="titlebar-menu-item"
                onClick={runMenuAction(onOpenAbout)}
              >
                <IconInfo size={16} />
                <span>关于 Heron-Agent</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className={`titlebar-icon-btn titlebar-sidebar-toggle ${sidebarCollapsed ? "is-collapsed" : ""}`}
          aria-pressed={sidebarCollapsed}
          aria-label={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
          title={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
          onClick={onToggleSidebar}
        >
          <IconSidebar />
        </button>
      </div>

      {center ? <div className="titlebar-center">{center}</div> : null}

      <div className="topbar-actions titlebar-actions">
        {children}
        {controls ? (
          <div className="titlebar-window-controls" role="group" aria-label="窗口控制">
            <button
              type="button"
              className="titlebar-window-btn"
              title="最小化"
              aria-label="最小化窗口"
              onClick={() => {
                void controls.minimize().catch(() => undefined);
              }}
            >
              <IconMinimize />
            </button>
            <button
              type="button"
              className="titlebar-window-btn"
              title={maximizeLabel}
              aria-label={`${maximizeLabel}窗口`}
              onClick={toggleMaximize}
            >
              <IconMaximize maximized={windowState.maximized} />
            </button>
            <button
              type="button"
              className="titlebar-window-btn is-close"
              title="关闭窗口（继续在后台运行）"
              aria-label="关闭窗口（继续在后台运行）"
              onClick={() => {
                void controls.close().catch(() => undefined);
              }}
            >
              <IconClose />
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
