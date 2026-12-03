import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminSession, mockApi, renderAt, Reply, resetApiState, signedInAsAdmin } from './mock-api';

const NOT_READY = { status: 'not_ready', checks: { database: 'failed', migrations: 'skipped' } };
const INFO = {
  name: 'EmuCat',
  version: '1.2.3',
  apiVersion: 'v1',
  protocolVersion: 7,
  emulatorTypes: ['86box', 'qemu'],
};

beforeEach(() => {
  mockApi({ 'GET /info': INFO });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  resetApiState();
});

describe('application shell', () => {
  it('shows the brand and the public navigation', async () => {
    const api = mockApi();
    renderAt('/');
    expect(screen.getByText('EmuCat')).toBeTruthy();
    const nav = screen.getByRole('navigation');
    expect(within(nav).getByRole('link', { name: 'Catalog' })).toBeTruthy();
    fireEvent.click(within(nav).getByRole('button', { name: 'Account menu' }));
    expect(within(nav).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
    await screen.findByText('No virtual machines yet');
    expect(within(nav).queryByRole('status')).toBeNull();
    expect(api.callsTo('GET', '/ready')).toEqual([]);
  });

  it('navigates between pages', async () => {
    mockApi({
      ...signedInAsAdmin,
      'GET /info': INFO,
      'GET /admin/summary': {
        vms: { total: 0, public: 0, private: 0 },
        media: { total: 0, public: 0, private: 0 },
      },
      'GET /admin/vms': {
        items: [],
        pagination: { page: 1, pageSize: 24, total: 0, totalPages: 0 },
      },
      'GET /admin/agents': { agents: [] },
    });
    renderAt('/');
    fireEvent.click(await screen.findByRole('link', { name: 'Admin' }));
    const sidebar = within(await screen.findByRole('navigation', { name: 'Admin' }));
    expect(await screen.findByRole('region', { name: 'System status' })).toBeTruthy();
    fireEvent.click(sidebar.getByRole('link', { name: 'Appearance' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Appearance' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'System status' })).toBeNull();
  });

  it('opens and closes the collapsed navigation independently of the header actions', () => {
    renderAt('/');
    const toggle = screen.getByRole('button', { name: 'Toggle navigation' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Account menu' })).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows a not-found page for unknown routes', () => {
    renderAt('/no/such/page');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });
});

describe('API status', () => {
  it.each([
    ['ready', 'API online', { status: 'ready', checks: { database: 'ok', migrations: 'ok' } }],
    ['not ready', 'API degraded', new Reply(503, NOT_READY)],
    ['unreachable', 'API offline', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a gateway error', 'API offline', () => new Response('Bad gateway', { status: 502 })],
    ['still checking', 'Checking API', () => new Promise(() => undefined)],
  ])('reports %s on the Admin landing page only', async (_state, label, readiness) => {
    const api = mockApi({ ...signedInAsAdmin, 'GET /ready': readiness });
    renderAt('/admin');
    const region = within(await screen.findByRole('region', { name: 'System status' }));
    expect(region.getByText('EmuCat API')).toBeTruthy();
    expect(await region.findByText(label, { exact: true })).toBeTruthy();
    expect(region.getByRole('status').textContent).toContain(label);
    expect(screen.getByRole('navigation', { name: '' }).textContent).not.toContain(label);
    expect(api.callsTo('GET', '/ready')).toHaveLength(1);
  });
});

describe('settings of a user who is not an administrator', () => {
  const user = { 'GET /auth/session': { session: adminSession({ role: 'user' }) } };
  beforeEach(() => {
    mockApi({ ...user, 'GET /info': INFO });
  });

  it('shows information from the server', async () => {
    renderAt('/settings');
    expect(await screen.findByText('1.2.3')).toBeTruthy();
  });

  it('says so when the server information is unavailable', async () => {
    mockApi(user);
    renderAt('/settings');
    expect(await screen.findByText('Server information is unavailable.')).toBeTruthy();
  });

  it('changes the theme', async () => {
    renderAt('/settings');
    fireEvent.click(await screen.findByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('dark');
    await screen.findByText('1.2.3');
  });

  it('is linked from the account page', async () => {
    mockApi({ ...user, 'GET /info': INFO, 'GET /account/sessions': { sessions: [] } });
    renderAt('/account');
    fireEvent.click(await screen.findByRole('link', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
  });
});

describe('Appearance, for an administrator', () => {
  it('is where an old link to Settings leads', async () => {
    mockApi({ ...signedInAsAdmin, 'GET /info': INFO });
    renderAt('/settings');
    expect(await screen.findByRole('heading', { level: 1, name: 'Appearance' })).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/admin/appearance');
  });

  it('changes the theme', async () => {
    mockApi(signedInAsAdmin);
    renderAt('/admin/appearance');
    fireEvent.click(await screen.findByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('dark');
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('light');
  });
});

describe('theme', () => {
  it('follows the system preference by default', () => {
    renderAt('/');
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('light');
    expect(screen.getByRole('button', { name: 'Theme: System' })).toBeTruthy();
  });

  it('follows a dark system preference, including when it changes', () => {
    const listeners: (() => void)[] = [];
    const media = {
      matches: true,
      addEventListener: (_: string, listener: () => void) => listeners.push(listener),
      removeEventListener: () => undefined,
    };
    vi.stubGlobal('matchMedia', () => media);
    renderAt('/');
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('dark');
    media.matches = false;
    listeners.forEach((listener) => listener());
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('light');
  });

  it('selects from all three choices, closes, and returns focus to the trigger', () => {
    renderAt('/');
    const trigger = () => screen.getByRole('button', { name: /^Theme:/ });
    for (const [label, value, resolved] of [
      ['Light', 'light', 'light'],
      ['Dark', 'dark', 'dark'],
      ['System', 'auto', 'light'],
    ] as const) {
      fireEvent.click(trigger());
      const dialog = screen.getByRole('dialog', { name: 'Theme' });
      expect(trigger().getAttribute('aria-expanded')).toBe('true');
      expect(
        within(dialog)
          .getAllByRole('button')
          .map((item) => item.textContent),
      ).toEqual(['Light', 'Dark', 'System']);
      fireEvent.click(within(dialog).getByRole('button', { name: label }));
      expect(screen.queryByRole('dialog', { name: 'Theme' })).toBeNull();
      expect(trigger().getAttribute('aria-label')).toBe(`Theme: ${label}`);
      expect(document.activeElement).toBe(trigger());
      expect(document.documentElement.getAttribute('data-bs-theme')).toBe(resolved);
      expect(localStorage.getItem('emucat.theme')).toBe(value);
    }
  });

  it.each([
    ['light', 'Light', 'light'],
    ['dark', 'Dark', 'dark'],
    ['auto', 'System', 'light'],
  ])('preserves the existing stored %s preference', (value, label, resolved) => {
    localStorage.setItem('emucat.theme', value);
    renderAt('/');
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe(resolved);
    fireEvent.click(screen.getByRole('button', { name: `Theme: ${label}` }));
    expect(screen.getByRole('button', { name: label, pressed: true })).toBeTruthy();
    expect(localStorage.getItem('emucat.theme')).toBe(value);
  });

  it('ignores an invalid saved preference', () => {
    localStorage.setItem('emucat.theme', 'neon');
    renderAt('/');
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('light');
    expect(screen.getByRole('button', { name: 'Theme: System' })).toBeTruthy();
  });
});
