import { SlidersHorizontal } from 'lucide-react';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export function PlaySettings({ summary, collapsed, children }: {
  summary: ReactNode; collapsed: boolean; children: ReactNode;
}) {
  if (!collapsed) return children;
  return <SettingsDisclosure summary={summary}>{children}</SettingsDisclosure>;
}

function SettingsDisclosure({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <section className="section play-settings">
      <div className="settings-heading">
        <h2>{t('ai.settings')}</h2>
        <button className="btn quiet" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <SlidersHorizontal size={16} aria-hidden="true" />{t(open ? 'ai.done' : 'ai.adjust')}
        </button>
      </div>
      <div>{summary}</div>
    </section>
    <div id={id} hidden={!open}>
      {open && <>
        {children}
        <p className="hint-text settings-note">{t('ai.liveNote')}</p>
      </>}
    </div>
  </>;
}

export function SettingsSummary({ items }: { items: ReactNode[] }) {
  return <p className="settings-summary">{items.map((item, index) => (
    <Fragment key={index}>{index > 0 && <span> · </span>}{item}</Fragment>
  ))}</p>;
}
