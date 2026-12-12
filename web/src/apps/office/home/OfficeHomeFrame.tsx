import type { ReactNode } from "react";
import "./home.css";

/**
 * The shared office home skeleton.
 *
 * Feishu's 云文档 home is the reference: one compact head (title + search +
 * sort + primary action), a row of four action cards, a quiet folder rail on
 * the left, and a document table on the right. Every app in the suite renders
 * through this frame so 文档 / 表格 / 演示 feel like one product.
 *
 * The frame is presentational only — each app keeps its own data and handlers.
 */

export interface OfficeHomeCard {
  id: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  onClick: () => void;
  testId?: string;
  disabled?: boolean;
}

export function OfficeHomeFrame({
  title,
  meta,
  toolbar,
  cards,
  sidebar,
  children,
}: {
  title: string;
  meta?: string;
  /** Search, sort, secondary actions. */
  toolbar?: ReactNode;
  cards?: OfficeHomeCard[];
  sidebar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="oh-page">
      <header className="oh-head">
        <div className="oh-title">
          <h1>{title}</h1>
          {meta ? <span className="oh-meta">{meta}</span> : null}
        </div>
        {toolbar ? <div className="oh-tools">{toolbar}</div> : null}
      </header>

      {cards && cards.length > 0 ? (
        <div className="oh-cards">
          {cards.map((card) => (
            <button
              key={card.id}
              type="button"
              className="oh-card"
              data-testid={card.testId}
              onClick={card.onClick}
              disabled={card.disabled}
            >
              <span className="oh-card-icon" aria-hidden>
                {card.icon}
              </span>
              <span className="oh-card-copy">
                <span className="oh-card-label">{card.label}</span>
                {card.hint ? <span className="oh-card-hint">{card.hint}</span> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="oh-body">
        {sidebar ? (
          <aside className="oh-side" aria-label={`${title}导航`}>
            {sidebar}
          </aside>
        ) : null}
        <section className="oh-main">{children}</section>
      </div>
    </div>
  );
}

/** A titled block inside the main column (folder grid, document table…). */
export function OfficeHomeSection({
  title,
  lead,
  extra,
  actions,
  children,
}: {
  title?: string;
  /** Left-aligned control cluster (view tabs) shown before the title. */
  lead?: ReactNode;
  extra?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="oh-section">
      {title || lead || actions ? (
        <div className="oh-section-head">
          {lead ? <div className="oh-section-lead">{lead}</div> : title ? <h2>{title}</h2> : <span />}
          {extra ? <span className="oh-section-extra">{extra}</span> : null}
          {actions ? <div className="oh-section-actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * Table shell for document lists: column headers above free-form rows. Each app
 * renders its own `<tr>`-like rows as `.oh-row` children.
 */
export function OfficeHomeTable({
  columns,
  children,
  empty,
}: {
  columns: string[];
  children: ReactNode;
  empty?: ReactNode;
}) {
  return (
    <div className="oh-table" role="table">
      <div className="oh-row oh-thead" role="row">
        {columns.map((label, index) => (
          <span key={label} className="oh-th" role="columnheader" data-col={index}>
            {label}
          </span>
        ))}
      </div>
      {empty ?? children}
    </div>
  );
}

export function OfficeHomeEmpty({
  icon,
  title,
  hint,
  action,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="oh-empty">
      <span className="oh-empty-icon" aria-hidden>
        {icon}
      </span>
      <strong>{title}</strong>
      {hint ? <p>{hint}</p> : null}
      {action}
    </div>
  );
}
