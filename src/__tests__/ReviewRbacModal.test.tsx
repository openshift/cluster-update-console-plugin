/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { k8sCreate, useK8sWatchResource } from '@openshift-console/dynamic-plugin-sdk';
import { ReviewRbacModal, ReviewRbacModalProps } from '../components/update-plan/ReviewRbacModal';
import { grantNameFor, buildReaderClusterRole } from '../utils/reader-rbac';
import { I18N_NAMESPACE } from '../utils/constants';

jest.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  ...jest.requireActual('@openshift-console/dynamic-plugin-sdk'),
  useK8sWatchResource: jest.fn(),
  useK8sModel: jest.fn((gvk: { kind: string }) => [
    { kind: gvk.kind, plural: 'plural', apiVersion: 'v1' },
    false,
  ]),
  k8sCreate: jest.fn(),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ResourceYAMLEditor: ({ initialResource, onChange, onSave }: any) => (
    <div data-testid="yaml-editor">
      {JSON.stringify(initialResource)}
      <button data-testid="fire-exact" onClick={() => onChange?.(JSON.stringify(initialResource))}>
        fire exact
      </button>
      <button
        data-testid="fire-modified"
        onClick={() =>
          onChange?.(
            JSON.stringify({
              ...initialResource,
              metadata: { ...initialResource.metadata, name: 'renamed' },
            }),
          )
        }
      >
        fire modified
      </button>
      <button data-testid="fire-create" onClick={() => onSave?.(JSON.stringify(initialResource))}>
        fire create
      </button>
    </div>
  ),
}));

const i18n = createInstance();
const roleName = grantNameFor(['my-extension']);
const exactRole = buildReaderClusterRole(['my-extension']);

const props: ReviewRbacModalProps = {
  onClose: jest.fn(),
  targets: ['my-extension'],
  planStatus: 'missing',
  runTarget: 'local',
  crbs: [],
  rolesByName: {},
  rbacReadable: true,
};

const view = (overrides: Partial<ReviewRbacModalProps> = {}) =>
  render(
    <I18nextProvider i18n={i18n}>
      <ReviewRbacModal {...props} {...overrides} />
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
  (useK8sWatchResource as jest.Mock).mockReturnValue([[], true, null]);
  (k8sCreate as jest.Mock).mockResolvedValue({});
});

it('renders the shared-grant explanation and step 1 (the ClusterRole) on a clean slate', () => {
  view();
  expect(screen.getByText(/shared Lightspeed reader identity/i).textContent).toContain(
    'lightspeed-agent',
  );
  expect(screen.getAllByTestId('yaml-editor').length).toBe(1);
  expect(screen.getByTestId('yaml-editor').textContent).toContain(roleName);
});

it('skips step 1 and offers step 2 when the exact role already exists (resumable)', () => {
  view({ rolesByName: { [roleName]: exactRole as never } });
  const editors = screen.getAllByTestId('yaml-editor');
  expect(editors.length).toBe(1);
  expect(editors[0].textContent).toContain('ClusterRoleBinding');
});

it('surfaces conflicts instead of the editor when a dangling binding carries the proposed name', () => {
  view({ crbs: [{ metadata: { name: roleName } }] as never });
  expect(screen.queryByTestId('yaml-editor')).toBeNull();
  expect(screen.getByText(/already exists/i).textContent).toContain(roleName);
});

it('falls back to manual guidance when checks cannot be completed', () => {
  view({ rbacReadable: false });
  expect(screen.queryByTestId('yaml-editor')).toBeNull();
  expect(
    screen.getByText(/could not complete its safety checks/i).textContent.length,
  ).toBeGreaterThan(0);
});

it('withdraws the create offer and reports Reader configuration found when coverage appears', () => {
  view({ planStatus: 'found' });
  expect(screen.queryByTestId('yaml-editor')).toBeNull();
  expect(screen.getByText(/Reader configuration found/i).textContent.length).toBeGreaterThan(0);
});

it('shows created-vs-reused cleanup guidance once the seed binding exists', () => {
  view({
    rolesByName: { [roleName]: exactRole as never },
    crbs: [
      {
        metadata: { name: roleName },
        roleRef: { kind: 'ClusterRole', name: roleName },
        subjects: [
          {
            kind: 'ServiceAccount',
            name: 'lightspeed-agent',
            namespace: 'openshift-lightspeed',
          },
        ],
      },
    ] as never,
  });
  expect(screen.getByText(/does not revoke access/i).textContent.length).toBeGreaterThan(0);
});

it('does not claim the grant is complete when a same-name binding grants a different identity', () => {
  // The binding carries the derived name and references the verified role,
  // but its subject is another service account: the plan still reports
  // missing access, so the success view must not appear.
  view({
    rolesByName: { [roleName]: exactRole as never },
    crbs: [
      {
        metadata: { name: roleName },
        roleRef: { kind: 'ClusterRole', name: roleName },
        subjects: [{ kind: 'ServiceAccount', name: 'other-sa', namespace: 'other-ns' }],
      },
    ] as never,
  });
  expect(screen.queryByText(/Reader configuration found/i)).toBeNull();
  expect(screen.queryByText(/does not revoke access/i)).toBeNull();
  expect(screen.getByText(/ClusterRoleBinding ".*" already exists/i).textContent).toContain(
    roleName,
  );
});

it('withdraws the step-2 create offer when the role vanishes mid-flow', () => {
  const { rerender } = view({ rolesByName: { [roleName]: exactRole as never } });
  expect(screen.getByText(/Step 2 of 2/i).textContent).toContain('ClusterRoleBinding');
  rerender(
    <I18nextProvider i18n={i18n}>
      <ReviewRbacModal {...props} rolesByName={{}} />
    </I18nextProvider>,
  );
  expect(screen.getByText(/no longer verified/i).textContent.length).toBeGreaterThan(0);
  expect(screen.queryByTestId('yaml-editor')).toBeNull();
});

it('does not claim a grant was found when the review withdraws for a non-coverage reason', () => {
  view({ planStatus: 'unableToVerify' });
  expect(screen.queryByText(/Reader configuration found/i)).toBeNull();
  expect(screen.getByText(/no longer applicable/i).textContent.length).toBeGreaterThan(0);
});

it('falls back to manual guidance when the RoleBinding watch errors', () => {
  (useK8sWatchResource as jest.Mock).mockImplementation(
    (query: { groupVersionKind: { kind: string } }) =>
      query.groupVersionKind.kind === 'RoleBinding'
        ? [[], false, new Error('403')]
        : [[], true, null],
  );
  view({});
  expect(screen.queryByTestId('yaml-editor')).toBeNull();
  expect(
    screen.getByText(/could not complete its safety checks/i).textContent.length,
  ).toBeGreaterThan(0);
});

it('surfaces a conflict when a differently-named ClusterRoleBinding references the role', () => {
  view({
    crbs: [
      { metadata: { name: 'other' }, roleRef: { kind: 'ClusterRole', name: roleName } },
    ] as never,
  });
  expect(screen.queryByTestId('yaml-editor')).toBeNull();
  expect(screen.getByText(/already references/i).textContent).toContain(roleName);
});

it('shows no deviation warning when the submitted YAML matches the reviewed manifest', () => {
  view();
  fireEvent.click(screen.getByTestId('fire-exact'));
  expect(screen.queryByText(/differs from the reviewed grant/i)).toBeNull();
});

it('warns when the submitted YAML deviates from the reviewed manifest', () => {
  view();
  fireEvent.click(screen.getByTestId('fire-modified'));
  expect(screen.getByText(/not conflict-checked/i).textContent.length).toBeGreaterThan(0);
});

it('creates the ClusterRole in place via the editor Create button without leaving the review', async () => {
  view();
  fireEvent.click(screen.getByTestId('fire-create'));
  await waitFor(() => expect(k8sCreate).toHaveBeenCalledTimes(1));
  const { model, data } = (k8sCreate as jest.Mock).mock.calls[0][0];
  expect(model.kind).toBe('ClusterRole');
  expect(data.metadata.name).toBe(roleName);
  expect(data.rules).toEqual(exactRole.rules);
  // The review stays mounted at step 1 until the live watches advance it.
  expect(screen.getByText(/Step 1 of 2/i).textContent).toContain('ClusterRole');
});

it('surfaces a create failure inline instead of navigating away', async () => {
  (k8sCreate as jest.Mock).mockRejectedValue(new Error('already exists'));
  view();
  fireEvent.click(screen.getByTestId('fire-create'));
  expect((await screen.findByText(/Create failed/i)).textContent?.length).toBeGreaterThan(0);
  expect(screen.getByText(/already exists/i).textContent.length).toBeGreaterThan(0);
  expect(screen.getByTestId('yaml-editor')).toBeTruthy();
});
