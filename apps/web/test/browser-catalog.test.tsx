import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type {
  BrowserCreatorConfiguration,
  BrowserVmCard,
  BrowserVmDetail,
} from '@emucat/contracts';
import { describe, expect, it } from 'vitest';
import {
  adminSession,
  apiError,
  emptyPage,
  mockApi,
  renderAt,
  signedInAsAdmin,
  type RecordedCall,
} from './mock-api';
import {
  creatorInventory,
  evidencePackage,
  inventoryPage,
  qualificationPlan,
  verifiedPlan,
} from './browser-qualification-fixtures';

const card = {
  emulatorType: 'pcjs',
  executionModel: 'browser',
  vmName: 'IBM AT - Reference Machine',
  displayName: null,
  summary: 'Synthetic private browser catalog fixture',
  visibility: 'private',
  mainImage: null,
  tags: [],
} satisfies BrowserVmCard;
const detail = {
  emulatorType: card.emulatorType,
  executionModel: card.executionModel,
  vmName: card.vmName,
  displayName: null,
  description: card.summary,
  visibility: card.visibility,
  mainImage: null,
  tags: [],
  gallery: [],
  actions: { execution: 'unavailable' },
} satisfies BrowserVmDetail;
const list = {
  ...emptyPage(),
  items: [card],
  pagination: { ...emptyPage().pagination, total: 1, totalPages: 1 },
};
const BROWSER_API = `/browser/vms/pcjs/${card.vmName}`;
const BROWSER_ROUTE = `/vms/pcjs/${encodeURIComponent(card.vmName)}`;
const owner = {
  'GET /auth/session': { session: adminSession({ role: 'user' }), browserEmulationEnabled: true },
};

describe('private browser catalog and detail', () => {
  it('makes all seven families and the 16 Experimental and four Validated options discoverable across 133 memberships without search', async () => {
    const api = mockApi({
      ...owner,
      'GET /browser/configurations': (call: RecordedCall) =>
        inventoryPage(Number(call.query.get('offset'))),
    });
    renderAt('/browser-vms/new');
    const family = await screen.findByLabelText<HTMLSelectElement>('Hardware family');
    expect([...family.options].slice(1).map((option) => option.textContent)).toEqual([
      'AT&T 6300',
      'Columbia MPC 1600',
      'COMPAQ DeskPro 386',
      'COMPAQ Portable',
      'IBM PC 5150',
      'IBM PC AT 5170',
      'IBM PC XT 5160',
    ]);
    const profile = screen.getByLabelText<HTMLSelectElement>('Hardware profile');
    const variants = screen.getByLabelText<HTMLSelectElement>('Configuration', { exact: true });
    const available = creatorInventory.filter(({ reasons }) => !reasons.length);
    const labels = [];
    for (const id of [...family.options].slice(1).map((option) => option.value)) {
      fireEvent.change(family, { target: { value: id } });
      expect(profile.value).toBe('');
      const familyItems = available.filter((item) => item.family === id);
      expect([...profile.options].slice(1).map((option) => option.value)).toEqual([
        ...new Set(familyItems.map((item) => item.profileId)),
      ]);
      for (const pid of [...profile.options].slice(1).map((option) => option.value)) {
        fireEvent.change(profile, { target: { value: pid } });
        expect(variants.value).toBe('');
        const options = [...variants.options].slice(1);
        expect(options.map((option) => option.value)).toEqual(
          familyItems
            .filter((item) => item.profileId === pid)
            .map((item) => `${pid}/${item.revision}/${item.tupleId}/abi3`),
        );
        labels.push(...options.map((option) => option.textContent));
      }
    }
    expect(labels.filter((label) => label?.endsWith('Validated'))).toHaveLength(4);
    expect(labels.filter((label) => label?.endsWith('Experimental'))).toHaveLength(16);
    expect(
      api.callsTo('GET', '/browser/configurations').map(({ query }) => query.get('offset')),
    ).toEqual([null, '50', '100']);
    fireEvent.change(variants, { target: { value: variants.options[1]!.value } });
    fireEvent.change(screen.getByLabelText(/Compatible storage configuration/), {
      target: { value: 'xt-type-3' },
    });
    fireEvent.change(profile, { target: { value: profile.options[1]!.value } });
    fireEvent.change(variants, { target: { value: variants.options[1]!.value } });
    expect(screen.getByLabelText<HTMLSelectElement>(/Compatible storage configuration/).value).toBe(
      '',
    );
    fireEvent.change(screen.getByLabelText('Search families, profiles and configurations'), {
      target: { value: 'IBM PC AT 5170' },
    });
    expect([...family.options].slice(1).map((option) => option.value)).toEqual(['ibm/5170']);
    expect(api.callsTo('GET', '/browser/configurations')).toHaveLength(3);
    fireEvent.click(screen.getByLabelText('Show unavailable configurations'));
    fireEvent.change(family, { target: { value: 'ibm/5170' } });
    fireEvent.change(profile, { target: { value: profile.options[1]!.value } });
    expect(
      within(variants).getAllByRole('option', { name: /Unqualified · Unavailable/ }).length,
    ).toBeGreaterThan(0);
  });

  it('blocks unavailable Creator tuples and submits only an exact selected revision', async () => {
    const configuration = {
      family: 'ibm/5150',
      profileId: 'profile-d5e49982692087f370bf',
      revision: 2,
      tupleId: 'config-9fbbe8a61850c1a18cd8',
      title: 'IBM PC 5150',
      profileTitle: 'PC 5150',
      cpu: 8088,
      cpuHz: 4_772_727,
      conventionalBytes: 262_144,
      extendedBytes: 0,
      video: 'CGA',
      qualification: 'experimental',
      reasons: [],
      floppyBays: [{ id: 'A', capacityKiB: 360, mediaKiB: [360] }],
      firmware: [{ role: 'bios', label: 'IBM PC BIOS' }],
      diskSlots: [],
    } satisfies BrowserCreatorConfiguration;
    const closed = {
      ...configuration,
      tupleId: 'config-00000000000000000000',
      title: 'Construction preview',
      reasons: ['construction_runtime_unavailable'],
      construction: {
        definitionDigest: 'd'.repeat(64),
        busAddressBits: 32,
        chipset: 'deskpro386',
        keyboard: 'us101',
        diskController: 'AT',
        diskTable: 'COMPAQ',
        peripherals: ['serial', 'mouse'],
        firmwareUses: ['bios', 'video-option'],
      },
    } satisfies BrowserCreatorConfiguration;
    const vmName = 'New PC';
    const created = {
      ...detail,
      vmName,
      hardware: { configuration, disk: null },
      actions: { execution: 'workbench' },
    } satisfies BrowserVmDetail;
    const api = mockApi({
      ...owner,
      'GET /browser/configurations': { items: [closed, configuration], nextOffset: null },
      'POST /browser/vms': { emulatorType: 'pcjs', vmName },
      [`GET /browser/vms/pcjs/${vmName}`]: created,
    });

    renderAt('/browser-vms/new');
    fireEvent.change(await screen.findByLabelText('VM name'), { target: { value: vmName } });
    const family = await screen.findByLabelText('Hardware family');
    const selectProfile = () => {
      fireEvent.change(family, { target: { value: configuration.family } });
      fireEvent.change(screen.getByLabelText('Hardware profile'), {
        target: { value: configuration.profileId },
      });
    };
    selectProfile();
    const variants = screen.getByLabelText('Configuration');
    expect(within(variants).queryByRole('option', { name: /Construction preview/ })).toBeNull();
    fireEvent.click(screen.getByLabelText('Show unavailable configurations'));
    selectProfile();
    const choose = (name: RegExp) => {
      const option = within(variants).getByRole<HTMLOptionElement>('option', { name });
      fireEvent.change(variants, { target: { value: option.value } });
    };
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Create private VM' });
    choose(/Construction preview/);
    expect(submit.disabled).toBe(true);
    expect(screen.getByText('32 bits')).toBeTruthy();
    expect(screen.getByText('US101')).toBeTruthy();
    expect(screen.getByText('AT · COMPAQ disk table')).toBeTruthy();
    expect(screen.getByText('No verified runtime is enabled for this construction.')).toBeTruthy();
    choose(/IBM PC 5150/);
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(await screen.findByRole('heading', { name: vmName, level: 1 })).toBeTruthy();
    expect(api.callsTo('POST', '/browser/vms')).toEqual([
      expect.objectContaining({
        body: {
          emulatorType: 'pcjs',
          vmName,
          hardware: {
            profileId: configuration.profileId,
            revision: 2,
            tupleId: configuration.tupleId,
          },
          diskTemplateId: null,
          displayName: null,
          description: null,
        },
      }),
    ]);
  });

  it('binds administrative approval to the dry run and verifies state after an uncertain response, without retrying the write', async () => {
    const base = '/admin/browser-library/hardware/construction-qualification/batch';
    let published = false;
    const api = mockApi({
      ...signedInAsAdmin,
      'GET /auth/session': { session: adminSession(), browserEmulationEnabled: true },
      [`POST ${base}/dry-run`]: () => (published ? verifiedPlan : qualificationPlan),
      [`POST ${base}/publish`]: () => {
        published = true;
        throw new TypeError('Failed to fetch');
      },
    });
    renderAt('/admin/browser-hardware');
    fireEvent.click(await screen.findByRole('button', { name: 'Qualification Management' }));
    const file = new File([], 'review.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', {
      value: () => Promise.resolve(JSON.stringify(evidencePackage)),
    });
    fireEvent.change(screen.getByLabelText('Qualification evidence package'), {
      target: { files: [file] },
    });
    const run = screen.getByRole('button', { name: 'Run dry run' });
    fireEvent.click(run);
    const digest = await screen.findByText('Verified package SHA-256:', { exact: false });
    expect(digest.textContent).toContain(qualificationPlan.packageSha256);
    expect(screen.getByText('1 in package; 2 other')).toBeTruthy();
    const publish = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Publish approved batch',
    });
    expect(publish.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I approve this exact package digest/));
    fireEvent.click(publish);
    expect(await screen.findByText(/Publication was not confirmed/)).toBeTruthy();
    expect(api.callsTo('POST', `${base}/publish`)).toEqual([
      expect.objectContaining({
        body: {
          evidence: evidencePackage,
          approveSha256: qualificationPlan.packageSha256,
          revisionImpactSha256: qualificationPlan.revisionImpactSha256,
        },
        headers: expect.objectContaining({ 'x-csrf-token': 'test-csrf-token' }),
      }),
    ]);
    fireEvent.click(run);
    expect(await screen.findByText(/Final verification passed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publish approved batch' })).toBeNull();
    expect(api.callsTo('POST', `${base}/publish`)).toHaveLength(1);
  });

  it('shows a private PCjs card beside the native catalog, supports filtering and opens the shared detail route', async () => {
    const api = mockApi({
      ...owner,
      'GET /catalog/vms': {
        ...list,
        items: [
          {
            emulatorType: 'qemu',
            vmName: 'Native VM',
            displayName: null,
            summary: null,
            mainImage: null,
            tags: [],
          },
        ],
      },
      'GET /browser/vms': list,
      [`GET ${BROWSER_API}`]: detail,
    });
    renderAt('/');
    expect(await screen.findByRole('link', { name: 'Native VM' })).toBeTruthy();
    const section = await screen.findByRole('region', { name: 'My browser virtual machines' });
    const link = await within(section).findByRole('link', { name: card.vmName });
    expect(within(section).getByText('Private')).toBeTruthy();
    expect(within(section).getByText('Browser')).toBeTruthy();
    expect(within(section).getByText('PCjs')).toBeTruthy();
    expect(link.getAttribute('href')).toBe(BROWSER_ROUTE);
    fireEvent.click(screen.getByRole('button', { name: 'PCjs' }));
    expect(screen.queryByRole('link', { name: 'Native VM' })).toBeNull();
    fireEvent.click(await screen.findByRole('link', { name: card.vmName }));
    expect(await screen.findByRole('heading', { level: 1, name: card.vmName })).toBeTruthy();
    const workbench = screen.getByRole<HTMLButtonElement>('button', { name: 'Open Workbench' });
    expect(workbench.disabled).toBe(true);
    expect(screen.getByText('Browser runtime integration is not yet available.')).toBeTruthy();
    expect(screen.getByText('Execution model')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /launch|restore|synchroniz/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /manage|version history/i })).toBeNull();
    expect(
      api.calls.some(({ path }) => path.startsWith('/admin/') || path.startsWith('/catalog/vms/')),
    ).toBe(false);
  });

  it.each([{ session: null, browserEmulationEnabled: true }, { session: adminSession() }])(
    'does not request or show a private resource when signed out or the flag is absent',
    async (session) => {
      const api = mockApi({ 'GET /auth/session': session });
      renderAt(BROWSER_ROUTE);
      expect(
        await screen.findByRole('heading', { name: 'This virtual machine is not available' }),
      ).toBeTruthy();
      expect(screen.queryByText(card.vmName)).toBeNull();
      expect(api.calls.filter(({ path }) => path.startsWith('/browser/'))).toEqual([]);
    },
  );

  it('hides browser navigation while disabled and preserves native rendering', async () => {
    const api = mockApi({ ...signedInAsAdmin, 'GET /admin/vms': emptyPage() });
    renderAt('/?emulator=pcjs');
    expect(
      await screen.findByRole('heading', { name: 'No registered virtual machines' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'PCjs' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'My browser virtual machines' })).toBeNull();
    expect(api.calls.filter(({ path }) => path.startsWith('/browser/'))).toEqual([]);
  });

  it('masks a denied direct URL for a signed-in administrator', async () => {
    const api = mockApi({
      'GET /auth/session': { session: adminSession(), browserEmulationEnabled: true },
      [`GET ${BROWSER_API}`]: apiError(404, 'vm_not_found', 'Virtual machine not found'),
    });
    renderAt(BROWSER_ROUTE);
    expect(
      await screen.findByRole('heading', { name: 'This virtual machine is not available' }),
    ).toBeTruthy();
    expect(screen.queryByText(card.vmName)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Workbench' })).toBeNull();
    expect(api.callsTo('GET', BROWSER_API)).toHaveLength(1);
  });

  it('handles loading and an API failure on direct navigation and retries in the existing shell', async () => {
    let fail: (value: unknown) => void = () => undefined;
    let tries = 0;
    const api = mockApi({
      ...owner,
      [`GET ${BROWSER_API}`]: () =>
        ++tries === 1
          ? new Promise((resolve) => {
              fail = resolve;
            })
          : detail,
    });
    renderAt(BROWSER_ROUTE);
    await waitFor(() => expect(api.callsTo('GET', BROWSER_API)).toHaveLength(1));
    expect(screen.getByText('Loading the virtual machine')).toBeTruthy();
    fail(apiError(500, 'internal_error', 'Internal error'));
    expect(
      await screen.findByRole('heading', { name: 'The virtual machine could not be loaded' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: card.vmName })).toBeTruthy();
  });
});
