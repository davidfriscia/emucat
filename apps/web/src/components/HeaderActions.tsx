import type { CurrentUser } from '@emucat/contracts';
import {
  Check,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  Sun,
  UserRound,
  createLucideIcon,
} from 'lucide-react';
import { Link } from 'react-router';
import { useTheme, type ThemePreference } from '../theme';
import { ICON_SIZE, IconLink } from './ui/IconButton';
import { InfoPopover } from './ui/Popover';

/*
 * GitHub's mark from Primer Octicons: https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg
 * Copyright (c) 2026 GitHub Inc. (MIT)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const GitHubMark = createLucideIcon('GitHubMark', [
  [
    'path',
    {
      key: 'mark',
      transform: 'scale(1.5)',
      fill: 'currentColor',
      stroke: 'none',
      d: 'M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656',
    },
  ],
]);

const THEMES = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'auto', label: 'System', icon: Monitor },
] as const satisfies readonly { value: ThemePreference; label: string; icon: typeof Sun }[];

const ACTION_CLASS = 'dropdown-item d-flex align-items-center gap-2 rounded';

function ThemeMenu() {
  const { preference, setPreference } = useTheme();
  const selected = THEMES.find(({ value }) => value === preference) ?? THEMES[2];
  return (
    <InfoPopover
      className="header-popover"
      icon={selected.icon}
      label={`Theme: ${selected.label}`}
      title="Theme"
      buttonClassName="header-control"
      tooltipPlacement="start"
      dismissOnBlur
      dismissOnAction
    >
      {THEMES.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          className={ACTION_CLASS}
          aria-pressed={preference === value}
          onClick={() => setPreference(value)}
        >
          <Icon size={ICON_SIZE} aria-hidden="true" />
          {label}
          {preference === value ? (
            <Check size={ICON_SIZE} className="ms-auto" aria-hidden="true" />
          ) : null}
        </button>
      ))}
    </InfoPopover>
  );
}

function AccountMenu({
  user,
  onNavigate,
  onSignOut,
}: {
  user?: CurrentUser | undefined;
  onNavigate: () => void;
  onSignOut: () => Promise<void>;
}) {
  const displayName = user?.displayName.trim() || user?.username.trim();
  const username = user?.username.trim();
  const initial = [displayName, username]
    .map((name) => name?.match(/^[\p{L}\p{N}]\p{M}*/u)?.[0])
    .find(Boolean)
    ?.toUpperCase();
  const role = user?.role === 'admin' ? 'Administrator' : 'Member';

  return (
    <InfoPopover
      className="header-popover"
      label="Account menu"
      title="Account"
      buttonClassName="header-control rounded-circle"
      tooltipPlacement="start"
      dismissOnBlur
      dismissOnAction
      buttonContent={
        <span
          className={`header-avatar${user ? ' header-avatar-signed-in' : ''}`}
          aria-hidden="true"
        >
          {initial ?? <UserRound size={ICON_SIZE} />}
        </span>
      }
    >
      {user ? (
        <>
          <Link to="/account" className="dropdown-item rounded text-wrap" onClick={onNavigate}>
            <strong className="d-block">{displayName || 'Signed-in user'}</strong>
            <span className="text-body-secondary">
              {username && username !== displayName ? `${username} · ` : ''}
              {role}
            </span>
          </Link>
          <hr className="dropdown-divider my-1" />
          <button type="button" className={ACTION_CLASS} onClick={() => void onSignOut()}>
            <LogOut size={ICON_SIZE} aria-hidden="true" />
            Sign out
          </button>
        </>
      ) : (
        <Link to="/login" className={ACTION_CLASS} onClick={onNavigate}>
          <LogIn size={ICON_SIZE} aria-hidden="true" />
          Sign in
        </Link>
      )}
    </InfoPopover>
  );
}

export function HeaderActions(props: Parameters<typeof AccountMenu>[0]) {
  return (
    <div className="header-actions d-flex align-items-center gap-1">
      <IconLink
        to="https://github.com/davidfriscia/emucat"
        target="_blank"
        rel="noopener noreferrer"
        icon={GitHubMark}
        label="View on GitHub"
        className="header-control"
      />
      <ThemeMenu />
      <span className="header-separator" aria-hidden="true" />
      <AccountMenu {...props} />
    </div>
  );
}
