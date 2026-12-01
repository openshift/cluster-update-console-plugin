/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { useK8sWatchResource } from '../preview/console-sdk';

// The real SDK returns [undefined, true, undefined] for a null query — that is
// the skip mechanism useReaderGrantStatus relies on. The preview shim must
// match it or every preview scenario crashes on a skipped watch.
it('returns a loaded empty result for null queries, matching the real SDK skip behavior', () => {
  const { result } = renderHook(() => useK8sWatchResource(null as never));
  expect(result.current).toEqual([undefined, true, undefined]);
});
