import { useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth';
import { ADMIN_PATH, CATALOG_PATH, globalAreaOf } from '../navigation';
import { BrandLogo } from './Brand';
import { HeaderActions } from './HeaderActions';
import { Box86MediaConfirmations } from './Box86MediaConfirmations';

/**
 * A global area is active anywhere inside it, which a link's own path matching cannot tell: a VM's management is
 * under /admin, yet it is part of the catalog. So these are plain links, marked from {@link globalAreaOf}.
 */
const areaLinkClass = (active: boolean) => `nav-link${active ? ' active' : ''}`;

export function Layout() {
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  const { state, signOut } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const area = globalAreaOf(pathname);
  const session = state.status === 'authenticated' ? state.session : null;
  const isAdmin = session?.user.role === 'admin';
  const nativeMediaPage = /^\/admin\/(?:agents|registrations|vms\/86box)(?:\/|$)/.test(pathname);

  const handleSignOut = async () => {
    closeMenu();
    // Leave first: a private page would otherwise react to the sign-out by redirecting to sign-in.
    await navigate('/');
    await signOut();
  };

  return (
    <div className="d-flex flex-column min-vh-100">
      <nav className="app-header navbar navbar-expand-lg border-bottom bg-body-tertiary">
        <div className="container">
          <Link to="/" className="navbar-brand me-auto me-lg-3" onClick={closeMenu}>
            <BrandLogo />
          </Link>
          <button
            type="button"
            className="navbar-toggler header-nav-toggle"
            aria-controls="main-navigation"
            aria-expanded={menuOpen}
            aria-label="Toggle navigation"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span className="navbar-toggler-icon" />
          </button>
          <div
            id="main-navigation"
            className={`navbar-collapse collapse order-1 order-lg-0${menuOpen ? ' show' : ''}`}
          >
            <ul className="navbar-nav me-auto">
              <li className="nav-item">
                <Link
                  to={CATALOG_PATH}
                  className={areaLinkClass(area === 'catalog')}
                  aria-current={area === 'catalog' ? 'page' : undefined}
                  onClick={closeMenu}
                >
                  Catalog
                </Link>
              </li>
              {isAdmin ? (
                <li className="nav-item">
                  <Link
                    to={ADMIN_PATH}
                    className={areaLinkClass(area === 'admin')}
                    aria-current={area === 'admin' ? 'page' : undefined}
                    onClick={closeMenu}
                  >
                    Admin
                  </Link>
                </li>
              ) : null}
            </ul>
          </div>
          <HeaderActions user={session?.user} onNavigate={closeMenu} onSignOut={handleSignOut} />
        </div>
      </nav>
      <main className="container flex-grow-1 py-4">
        <Outlet />
      </main>
      {isAdmin && nativeMediaPage ? <Box86MediaConfirmations /> : null}
    </div>
  );
}
