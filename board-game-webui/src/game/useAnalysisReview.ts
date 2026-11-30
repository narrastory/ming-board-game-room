import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

type ReviewState = { review: { record: string; startFen?: string } };

export function useAnalysisReview(enabled: boolean, load: (record: string) => boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const [review, setReview] = useState(false);
  const handled = useRef<string>(undefined);
  const loadRecord = useEffectEvent(load);
  const record = (location.state as ReviewState | null)?.review?.record;
  useEffect(() => {
    if (!enabled || typeof record !== 'string' || handled.current === location.key) return;
    handled.current = location.key;
    setReview(loadRecord(record));
    void navigate(location.pathname, { replace: true, state: null, preventScrollReset: true });
  }, [enabled, location.key, location.pathname, navigate, record]);
  return { review, clearReview: () => setReview(false) };
}
