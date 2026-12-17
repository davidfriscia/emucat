import { useEffect, useRef, type ReactNode } from 'react';

export function Menu({
  label,
  children,
  placement,
}: {
  label: string;
  children: ReactNode;
  placement?: 'down' | 'side';
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const timer = useRef(0);
  const items = (details: HTMLDetailsElement) =>
    Array.from(
      details.querySelectorAll<HTMLElement>(
        ':scope > .wb-menu-items > button:not(:disabled), :scope > .wb-menu-items > details > summary',
      ),
    );
  const position = (details: HTMLDetailsElement) => {
    if (!placement || !details.open) return;
    const desk = details.closest('.wb-desktop')?.getBoundingClientRect();
    const anchor = details.querySelector('summary')?.getBoundingClientRect();
    const panel = details.querySelector<HTMLDivElement>(':scope > .wb-menu-items');
    if (!desk || !anchor || !panel) return;
    const origin = details.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel;
    const side = placement === 'side';
    const left = side
      ? anchor.right + width <= desk.right
        ? anchor.right
        : anchor.left - width
      : anchor.left;
    const top = side
      ? anchor.top
      : anchor.bottom + height <= desk.bottom
        ? anchor.bottom
        : anchor.top - height;
    panel.style.left = `${Math.max(desk.left + 2, Math.min(left, desk.right - width - 2)) - origin.left}px`;
    panel.style.top = `${Math.max(desk.top + 2, Math.min(top, desk.bottom - height - 2)) - origin.top}px`;
  };
  useEffect(() => {
    const details = menu.current;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (details?.open && event.target instanceof Node && !details.contains(event.target))
        details.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, []);
  return (
    <details
      ref={menu}
      className="wb-menu"
      data-placement={placement}
      onToggle={(event) => {
        const details = event.currentTarget;
        if (event.target !== details || !placement) return;
        position(details);
        if (!details.open)
          details
            .querySelectorAll('details[open]')
            .forEach((child) => child.removeAttribute('open'));
        else if (placement === 'side')
          Array.from(details.parentElement?.children ?? []).forEach((sibling) => {
            if (sibling !== details && sibling instanceof HTMLDetailsElement) sibling.open = false;
          });
      }}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(
          () => {
            if (menu.current) menu.current.open = true;
          },
          placement === 'side' ? 140 : 120,
        );
      }}
      onPointerLeave={() => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          if (menu.current) menu.current.open = false;
        }, 280);
      }}
      onKeyDown={(event) => {
        const details = event.currentTarget;
        const summary = details.querySelector('summary');
        if (
          (event.key === 'Escape' || (placement === 'side' && event.key === 'ArrowLeft')) &&
          details.open
        ) {
          details.open = false;
          summary?.focus();
          event.stopPropagation();
        } else if (placement) {
          const options = items(details);
          const index = options.findIndex((option) => option === event.target);
          if (
            event.target === summary &&
            (event.key === 'ArrowDown' || (placement === 'side' && event.key === 'ArrowRight'))
          ) {
            details.open = true;
            position(details);
            options[0]?.focus();
          } else if (index >= 0 && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? options.length - 1
                  : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) %
                    options.length;
            options[next]?.focus();
          } else return;
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <summary aria-haspopup={placement ? 'menu' : undefined}>
        {label}
        {placement === 'side' && <span aria-hidden="true" className="wb-submenu-arrow" />}
      </summary>
      <div
        className="wb-menu-items"
        role={placement ? 'menu' : undefined}
        aria-label={placement ? label : undefined}
        onClick={(event) => {
          const target = event.target;
          if (!(target instanceof Element) || !target.closest('button') || !menu.current) return;
          menu.current.open = false;
          if (placement === 'down') menu.current.querySelector('summary')?.focus();
        }}
      >
        {children}
      </div>
    </details>
  );
}
