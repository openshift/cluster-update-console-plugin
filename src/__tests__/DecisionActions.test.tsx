/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { checkAccess, useK8sWatchResource } from '@openshift-console/dynamic-plugin-sdk';
import DecisionActions from '../components/update-plan/DecisionActions';
import { LightspeedAgenticRun, RemediationOption } from '../models/agenticrun';
import { I18N_NAMESPACE } from '../utils/constants';

jest.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  ...jest.requireActual('@openshift-console/dynamic-plugin-sdk'),
  useK8sWatchResource: jest.fn(),
  checkAccess: jest.fn(),
  k8sPatch: jest.fn(),
}));

const i18n = createInstance();
const run = {
  metadata: { name: 'run', namespace: 'openshift-lightspeed' },
} as LightspeedAgenticRun;
const option: RemediationOption = {
  title: 'Bump extensions',
  remediationPlan: { description: 'd', actions: [] },
};
const approval = [
  { metadata: { name: 'run', namespace: 'openshift-lightspeed', resourceVersion: '1' }, spec: {} },
];

const view = (readerStatus?: string, onReviewRbac?: () => void) =>
  render(
    <I18nextProvider i18n={i18n}>
      <DecisionActions
        agenticRun={run}
        selectedOption={option}
        selectedOptionIndex={0}
        readerStatus={readerStatus as never}
        onReviewRbac={onReviewRbac}
      />
    </I18nextProvider>,
  );

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    defaultNS: I18N_NAMESPACE,
    resources: {
      en: {
        [I18N_NAMESPACE]: jest.requireActual(
          '../../locales/en/plugin__cluster-update-console-plugin.json',
        ),
      },
    },
  });
});

beforeEach(() => {
  (useK8sWatchResource as jest.Mock).mockImplementation(
    (query: { groupVersionKind: { kind: string } }) =>
      query.groupVersionKind.kind === 'AgenticRunApproval'
        ? [approval, true, null]
        : [[], true, null],
  );
  (checkAccess as jest.Mock).mockResolvedValue({ status: { allowed: true } });
});

const openConfirm = async () => {
  const button = await screen.findByRole('button', { name: /Approve plan/i });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
};

it('opens the confirmation and shows the missing-RBAC warning with a Review RBAC action', async () => {
  const onReviewRbac = jest.fn();
  view('missing', onReviewRbac);
  await openConfirm();
  expect(
    screen.getByText(/missing read access to ClusterExtensions/i).textContent.length,
  ).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: /Review RBAC/i }));
  expect(onReviewRbac).toHaveBeenCalledTimes(1);
});

it('shows the could-not-verify wording (and no create action) for unableToVerify', async () => {
  view('unableToVerify');
  await openConfirm();
  expect(
    screen.getByText(/couldn't verify Lightspeed's reader configuration/i).textContent.length,
  ).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: /Review RBAC/i })).toBeNull();
});

it('shows no reader warning for notApplicable or found', async () => {
  const { unmount } = view('notApplicable');
  await openConfirm();
  expect(screen.queryByText(/reader configuration/i)).toBeNull();
  unmount();
  view('found');
  await openConfirm();
  expect(screen.queryByText(/reader configuration/i)).toBeNull();
});

it('updates the warning live if the grant disappears while the confirmation is open', async () => {
  const { rerender } = view('found');
  await openConfirm();
  expect(screen.queryByText(/reader configuration/i)).toBeNull();
  rerender(
    <I18nextProvider i18n={i18n}>
      <DecisionActions
        agenticRun={run}
        selectedOption={option}
        selectedOptionIndex={0}
        readerStatus="missing"
      />
    </I18nextProvider>,
  );
  expect(
    screen.getByText(/missing read access to ClusterExtensions/i).textContent.length,
  ).toBeGreaterThan(0);
});

it('never disables the Approve plan button for any reader status', async () => {
  for (const status of ['missing', 'unableToVerify', 'found', 'notApplicable']) {
    const { unmount } = view(status);
    await openConfirm();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(
      (screen.getByRole('button', { name: /Approve plan/i }) as HTMLButtonElement).disabled,
    ).toBe(false);
    unmount();
  }
});
