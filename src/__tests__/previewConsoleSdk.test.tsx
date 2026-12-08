/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { useK8sWatchResource, useK8sModels } from '../preview/console-sdk';
import { resourcesFor } from '../preview/data';
import { extractOlmTargets } from '../utils/reader-rbac';

// The real SDK returns [undefined, true, undefined] for a null query — that is
// the skip mechanism useReaderGrantStatus relies on. The preview shim must
// match it or every preview scenario crashes on a skipped watch.
it('returns a loaded empty result for null queries, matching the real SDK skip behavior', () => {
  const { result } = renderHook(() => useK8sWatchResource(null as never));
  expect(result.current).toEqual([undefined, true, undefined]);
});

// The OLMv1 preview fixture: the model is served, the plan touches a named
// ClusterExtension, and the RBAC watches return empty lists — together these
// drive the unable-to-verify reader advisory in `yarn preview`.
it('serves the ClusterExtension model with discovery complete', () => {
  const [models, inFlight] = useK8sModels();
  expect(inFlight).toBe(false);
  expect(
    Object.values(models).some(
      (model) =>
        model.apiGroup === 'olm.operatorframework.io' && model.plural === 'clusterextensions',
    ),
  ).toBe(true);
});

it('the preview remediation option reads a named ClusterExtension', () => {
  const { results } = resourcesFor('Proposed', 1);
  const option = results[0].status?.options?.[0];
  expect(extractOlmTargets(option?.rbac)).toEqual({
    touchesOlmV1: true,
    targets: ['community-operator-hub'],
  });
});

it('watches ClusterExtensions and empty RBAC lists for the reader-grant check', () => {
  const extensions = renderHook(() =>
    useK8sWatchResource<{ metadata?: { name?: string } }[]>({
      groupVersionKind: { kind: 'ClusterExtension' },
    }),
  ).result.current;
  expect(extensions[0]?.map((item) => item.metadata?.name)).toEqual([
    'community-operator-hub',
    'monitoring-stack',
  ]);
  const crbs = renderHook(() =>
    useK8sWatchResource<unknown[]>({ groupVersionKind: { kind: 'ClusterRoleBinding' } }),
  ).result.current;
  expect(crbs[0]).toEqual([]);
});
