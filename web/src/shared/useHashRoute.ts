import { useEffect, useRef } from "react";

export type AppView =
  | "chat"
  | "tasks"
  | "workbench"
  | "office"
  | "automation"
  | "inbox"
  | "results"
  | "briefing"
  | "saved"
  | "search"
  | "life"
  | "plugins"
  | "evolution"
  | "ops"
  | "settings"
  | "users";

/** Office suite sub-apps (heron docs / sheets / slides). */
export type OfficeAppRoute = "docs" | "sheets" | "slides";

export interface RouteState {
  view: AppView;
  chatSessionId?: string;
  activeAutomationId?: string;
  activeWorkbenchId?: string;
  briefingPeriod?: "day" | "week";
  officeApp?: OfficeAppRoute;
  officeItemId?: string;
}

const OFFICE_APPS = new Set<OfficeAppRoute>(["docs", "sheets", "slides"]);

export function encodeRouteHash(state: RouteState): string {
  switch (state.view) {
    case "chat":
      return state.chatSessionId ? `#/chat/${encodeURIComponent(state.chatSessionId)}` : "#/chat";
    case "automation":
      return state.activeAutomationId ? `#/automation/${encodeURIComponent(state.activeAutomationId)}` : "#/automation";
    case "workbench":
      return state.activeWorkbenchId ? `#/workbench/${encodeURIComponent(state.activeWorkbenchId)}` : "#/workbench";
    case "briefing":
      return `#/briefing/${state.briefingPeriod === "week" ? "week" : "day"}`;
    case "office": {
      const app = state.officeApp && OFFICE_APPS.has(state.officeApp) ? state.officeApp : "docs";
      return state.officeItemId
        ? `#/office/${app}/${encodeURIComponent(state.officeItemId)}`
        : `#/office/${app}`;
    }
    default:
      return `#/${state.view}`;
  }
}

export function parseRouteHash(hash: string): RouteState | null {
  const clean = hash.replace(/^#\/?/, "").trim();
  if (!clean) return null;
  const [seg0, seg1, seg2] = clean.split("/");
  const decode = (v?: string) => {
    if (!v) return undefined;
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };
  switch (seg0) {
    case "chat":
      return { view: "chat", chatSessionId: decode(seg1) };
    case "automation":
    case "monitor":
      return { view: "automation", activeAutomationId: decode(seg1) };
    case "workbench":
      return { view: "workbench", activeWorkbenchId: decode(seg1) };
    case "office": {
      const officeApp = seg1 && OFFICE_APPS.has(seg1 as OfficeAppRoute) ? (seg1 as OfficeAppRoute) : "docs";
      return { view: "office", officeApp, officeItemId: decode(seg2) };
    }
    case "briefing":
      return { view: "briefing", briefingPeriod: seg1 === "week" ? "week" : "day" };
    case "tasks":
    case "inbox":
    case "results":
    case "saved":
    case "search":
    case "life":
    case "plugins":
    case "evolution":
    case "ops":
    case "settings":
    case "users":
      return { view: seg0 };
    default:
      return null;
  }
}

/**
 * Bidirectional URL hash synchronization so browser Back/Forward and page
 * reloads preserve the user's current view, session, automation, workbench or
 * office document.
 */
export function useHashRoute(
  current: RouteState,
  onNavigate: (next: RouteState) => void,
): void {
  const suppressRef = useRef(false);
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;

  useEffect(() => {
    const initial = parseRouteHash(window.location.hash);
    if (initial) {
      suppressRef.current = true;
      onNavigateRef.current(initial);
    }
    const handleHashChange = () => {
      const parsed = parseRouteHash(window.location.hash);
      if (!parsed) return;
      suppressRef.current = true;
      onNavigateRef.current(parsed);
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useEffect(() => {
    if (suppressRef.current) {
      suppressRef.current = false;
      return;
    }
    const desired = encodeRouteHash(current);
    if (window.location.hash !== desired) {
      window.history.replaceState(null, "", desired);
    }
  }, [
    current.view,
    current.chatSessionId,
    current.activeAutomationId,
    current.activeWorkbenchId,
    current.briefingPeriod,
    current.officeApp,
    current.officeItemId,
  ]);
}
