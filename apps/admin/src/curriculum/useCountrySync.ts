import { useEffect, useRef } from 'react';
import { SetURLSearchParams } from 'react-router-dom';
import { setCountry, useCountry } from './api';

/**
 * Keeps a page's `?country=` and the top bar's country in step, on the same page (no navigation):
 * - the country changed in the top bar: the page moves to that country in place (its path below the country is
 *   dropped, the `keep` parameters stay), so its lists reload for the new country;
 * - the page was opened with a country in its address (a link, the search, a recent lesson): the top bar follows it.
 * Pages without a country in the address simply read useCountry() and reload when it changes.
 */
export function useCountrySync(params: URLSearchParams, setParams: SetURLSearchParams, keep: string[] = []) {
  const global = useCountry();
  const inUrl = Number(params.get('country')) || null;
  const prev = useRef({ global, inUrl });
  useEffect(() => {
    const globalChanged = prev.current.global !== global;
    prev.current = { global, inUrl };
    if (!inUrl || inUrl === global) return;
    if (globalChanged && global) {
      const q = new URLSearchParams({ country: String(global) });
      for (const k of keep) if (params.get(k)) q.set(k, params.get(k)!);
      setParams(q, { replace: true });
    } else {
      setCountry(inUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [global, inUrl]);
}
