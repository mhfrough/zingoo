import {
  ChangeDetectionStrategy, Component, DestroyRef, EnvironmentInjector, computed, effect, inject, signal, viewChild,
} from '@angular/core';
import { Location as AppLocation } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  NavigationCancel, NavigationEnd, NavigationError, NavigationStart, Router, RouterLink, RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { SettingsStore } from '../core/settings.store';
import { Identity, PlatformStore } from '../core/platform.store';
import { NAV, NAV_GROUPS, NavItem, homePath, pageKey, visibleNav } from '../portal.config';
import { errorText } from '../shared/errors';
import { CONNECTION_STATUS, ConnectionStatus, IconComponent, RowFocus, ToastService, UnsavedChanges } from '../ui';
import { ViewAsOption } from '../core/auth.service';
import { prefersReducedMotion } from '../ui/motion';
import { NotificationBell } from './notification-bell';
import { NotificationCenter, PendingItem } from './notification-center';
import { PendingPanel } from './pending-panel';

/** Sidebar + top bar around every portal page. Below 1100px the sidebar is a drawer. */
@Component({
  selector: 'app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, IconComponent, ConnectionStatus, NotificationBell, PendingPanel],
  templateUrl: './shell.html',
})
export class Shell {
  protected auth = inject(AuthService);
  /** loads the company settings and pick-lists once after sign-in, so every page and form can use them */
  private store = inject(SettingsStore);
  private router = inject(Router);
  private appLocation = inject(AppLocation);
  /** the platform name and logo, and who is signed in (the sidebar shows both) */
  protected platform = inject(PlatformStore);
  /** the role under the name in the top bar: the root account shows as the super admin */
  protected roleLabel = computed(() => {
    const u = this.auth.user();
    return u?.isRoot && !u.viewAs ? 'Super admin' : u?.role ?? '';
  });
  private unsaved = inject(UnsavedChanges);
  /** sign out, asking first when a form has unsaved changes */
  protected async signOut() {
    if (await this.unsaved.confirmLeave()) this.auth.logout();
  }

  protected kindLabel(kind: Identity['kind']) {
    return { company: 'Company', distributor: 'Distributor', manufacturer: 'Manufacturer', platform: 'Platform' }[kind];
  }

  /** realtime connection state for the top bar pill (hidden until the platform layer provides CONNECTION_STATUS) */
  protected conn = inject(CONNECTION_STATUS, { optional: true });
  private center = inject(NotificationCenter);
  /** the number next to a menu item: what waits on this login there (null = nothing, no badge) */
  protected navBadge = (n: NavItem) => this.center.badges().pages[pageKey(n)] || null;

  private toast = inject(ToastService);
  /** an Admin can switch to another account; while switched, the top bar offers the way back */
  protected viewing = computed(() => !!this.auth.user()?.viewAs);
  /** the line under the brand when the platform has no tagline: what this login is using */
  protected portalLabel = computed(() => {
    const role = this.auth.user()?.role;
    return role === 'Manufacturer' ? 'Manufacturer portal' : role === 'Distributor' ? 'Distributor portal' : 'Operations';
  });
  private viewAsOptions = signal<{ users: ViewAsOption[]; roles: string[] }>({ users: [], roles: [] });
  /** every role with its logins; a role without one offers to make it */
  protected viewAsGroups = computed(() => {
    const { users, roles } = this.viewAsOptions();
    return roles.map((role) => ({ role, users: users.filter((u) => u.role === role && u.id !== this.auth.user()?.id) }));
  });

  protected navOpen = signal(false);
  /** page has scrolled under the top bar */
  protected scrolled = signal(false);
  /** page has scrolled about a screen: show the back-to-top button */
  protected showTop = signal(false);
  /** a lazy page chunk is loading */
  protected loadingPage = signal(false);

  /** menu groups, limited to the pages this role may open (empty groups are dropped) */
  protected groups = computed(() => {
    const items = visibleNav(this.auth.user()?.pages).filter((n) => !n.hidden);
    return NAV_GROUPS.map((name) => ({ name, items: items.filter((n) => n.group === name) })).filter(
      (g) => g.items.length,
    );
  });

  private url = toSignal(
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)),
    { initialValue: this.router.url },
  );

  /** the page path without ?query, so switching a tab does not scroll the page back to the top */
  private path = computed(() => this.url().split('?')[0].split('#')[0]);

  protected current = computed(() => NAV.find((n) => this.url().startsWith(`/admin/${n.path}`)));

  protected initial = computed(() => (this.auth.user()?.name ?? '?').charAt(0).toUpperCase());

  constructor() {
    // close the drawer after every navigation, and start the new page at the top (instantly, not smoothly)
    effect(() => {
      this.path();
      this.navOpen.set(false);
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    });

    // scroll state, read at most once per frame
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const y = window.scrollY;
        this.scrolled.set(y > 4);
        this.showTop.set(y > 480);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    const sub = this.router.events.subscribe((e) => {
      if (e instanceof NavigationStart) this.loadingPage.set(true);
      else if (e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError) {
        this.loadingPage.set(false);
      }
    });

    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
      sub.unsubscribe();
    });
  }

  /** the logins to preview, loaded once for an Admin */
  protected loadViewAs() {
    if (this.viewAsOptions().roles.length || this.auth.user()?.role !== 'Admin' || this.viewing()) return;
    this.auth.viewAsOptions().subscribe({ next: (o) => this.viewAsOptions.set(o), error: () => {} });
  }

  protected switchTo(select: HTMLSelectElement) {
    const id = select.value;
    select.value = '';
    if (!id) return;
    // remember where the Admin was, so Back to my account returns there
    // a switch from one viewed account to another keeps the Admin's first page
    try { if (!sessionStorage.getItem('zg-back-to')) sessionStorage.setItem('zg-back-to', this.router.url); } catch { /* storage blocked: back goes to Settings */ }
    this.auth.viewAs(id).subscribe({
      // a full reload so every page and store reads with the new login
      next: (res) => this.reloadAt(homePath(res.user.pages)),
      error: (err) => this.toast.error(errorText(err)),
    });
  }

  protected backToOwn() {
    this.auth.backToOwn();
    let back: string | null = null;
    try { back = sessionStorage.getItem('zg-back-to'); sessionStorage.removeItem('zg-back-to'); } catch { /* storage blocked */ }
    this.reloadAt(back && back.startsWith('/admin/') ? back : '/admin/settings');
  }

  /** a full page load of an app path; the app may be served under a folder (/erp/), which the browser needs in the address */
  private reloadAt(path: string) {
    location.assign(this.appLocation.prepareExternalUrl(path));
  }

  private rowFocus = inject(RowFocus);
  private injector = inject(EnvironmentInjector);
  private outlet = viewChild.required(RouterOutlet);

  /** a pending action was chosen: go to its page and tab, show the record there and open its form */
  protected async openPending(i: PendingItem) {
    const here = i.link.split('?')[0] === this.path();
    if (here) {
      // already on that page: start it again, so its tables hold what the sidebar just read
      if (!(await this.unsaved.confirmLeave())) return;
      await this.router.navigateByUrl(i.link);
      const outlet = this.outlet();
      const route = outlet.activatedRoute;
      outlet.deactivate();
      outlet.activateWith(route, this.injector);
    } else if ((await this.router.navigateByUrl(i.link)) === false) {
      return; // the reader kept an unsaved form
    }
    this.rowFocus.show(i);
  }

  protected toTop() {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
  }
}
