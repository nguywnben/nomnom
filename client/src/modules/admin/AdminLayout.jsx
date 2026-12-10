import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import Avatar from '../../components/Avatar.jsx';
import Badge from '../../components/Badge.jsx';
import Button, { IconButton } from '../../components/Button.jsx';
import Drawer from '../../components/Drawer.jsx';
import Icon from '../../components/Icon.jsx';
import Logo from '../../components/Logo.jsx';
import Modal from '../../components/Modal.jsx';
import SkipLink from '../../components/SkipLink.jsx';
import { useApp } from '../../context/AppContext.jsx';
import { useUnreadNotificationCount } from '../../hooks/useUnreadNotificationCount.js';
import { scheduleRoutePreload } from '../../lib/routePreload.js';

const ADMIN_ROUTE_PRELOADERS = [
  () => import('./Overview.jsx'),
  () => import('./Orders.jsx'),
  () => import('./RestaurantApprovals.jsx'),
  () => import('./Accounts.jsx'),
  () => import('./Promotions.jsx'),
  () => import('./ReviewsModeration.jsx'),
  () => import('./Financial.jsx'),
  () => import('./ContentManagement.jsx'),
  () => import('./System.jsx'),
  () => import('./Notifications.jsx'),
];

const links = [
  { to: '/admin', label: 'Tổng quan', icon: 'grid', end: true },
  { to: '/admin/orders', label: 'Đơn hàng', icon: 'package' },
  { to: '/admin/restaurants', label: 'Quán ăn', icon: 'store' },
  { to: '/admin/accounts', label: 'Tài khoản', icon: 'user' },
  { to: '/admin/promotions', label: 'Khuyến mãi', icon: 'zap' },
  { to: '/admin/reviews', label: 'Đánh giá', icon: 'starFilled' },
  { to: '/admin/financial', label: 'Tài chính', icon: 'wallet' },
  { to: '/admin/content', label: 'Nội dung', icon: 'image' },
  { to: '/admin/system', label: 'Hệ thống', icon: 'cog' },
];

const sidebarOrder = [
  '/admin',
  '/admin/orders',
  '/admin/restaurants',
  '/admin/accounts',
  '/admin/promotions',
  '/admin/reviews',
  '/admin/financial',
  '/admin/content',
  '/admin/system',
];

links.sort((left, right) => sidebarOrder.indexOf(left.to) - sidebarOrder.indexOf(right.to));

// ---------------------------------------------------------------------------
// AdminLayout — responsive dashboard.
//   • Mobile (<768px): hamburger → off-canvas left Drawer.
//   • Desktop (>=768px): collapsible persistent sidebar.
//   • Header on both: search bar (collapsed to icon on mobile).
// ---------------------------------------------------------------------------
export default function AdminLayout() {
  const nav = useNavigate();
  const { currentAdmin, logout } = useApp();
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const notifCount = useUnreadNotificationCount(Boolean(currentAdmin));

  useEffect(() => scheduleRoutePreload(ADMIN_ROUTE_PRELOADERS), []);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      nav('/login', { replace: true });
    } catch {
      // ignore
    } finally {
      setLoggingOut(false);
      setLogoutConfirmOpen(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-canvas-soft">
      <SkipLink />
      {/* Desktop sidebar — persistent, collapsible */}
      <aside
        className={clsx(
          'sticky top-0 hidden h-screen border-r border-hairline bg-surface-card transition-[width] duration-200 md:flex md:flex-col',
          collapsed ? 'w-[68px]' : 'w-[244px]',
        )}
      >
        <div className="flex h-16 items-center justify-between px-base">
          {!collapsed && <Logo size="sm" />}
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="grid h-9 w-9 place-items-center rounded-md text-body hover:bg-canvas-soft hover:text-ink"
            aria-label="Bật/tắt thanh bên"
          >
            <Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={14} />
          </button>
        </div>
        {!collapsed && (
          <div className="px-sm py-2">
            <Badge tone="outline">Quản trị viên</Badge>
          </div>
        )}
        <SidebarLinks collapsed={collapsed} />
        <SidebarFooter
          currentAdmin={currentAdmin}
          collapsed={collapsed}
          onLogout={() => setLogoutConfirmOpen(true)}
        />
      </aside>

      {/* Mobile drawer sidebar */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Quản trị viên"
        side="left"
        width="md"
      >
        <SidebarLinks collapsed={false} onItemClick={() => setDrawerOpen(false)} />
        <SidebarFooter
          currentAdmin={currentAdmin}
          onItemClick={() => setDrawerOpen(false)}
          onLogout={() => {
            setDrawerOpen(false);
            setLogoutConfirmOpen(true);
          }}
        />
      </Drawer>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile header */}
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-hairline bg-canvas px-base md:hidden">
          <button
            onClick={() => setDrawerOpen(true)}
            aria-label="Mở menu"
            className="grid h-11 w-11 place-items-center -ml-2 rounded-md text-ink hover:bg-canvas-soft"
          >
            <Icon name="menu" size={18} />
          </button>
          <div className="flex-1 leading-tight">
            <div className="text-caption-uppercase text-body">Quản trị viên</div>
            <div className="text-body-sm font-semibold text-ink">Tổng quan nền tảng</div>
          </div>
          <IconButton
            icon="bell"
            label="Thông báo"
            size="sm"
            badge={notifCount > 0 ? (notifCount > 9 ? '9+' : notifCount) : undefined}
            onClick={() => nav('/admin/notifications')}
          />
        </header>

        {/* Desktop header */}
        <header className="hidden h-16 items-center gap-base border-b border-hairline bg-canvas px-xl md:flex">
          <div className="shrink-0">
            <div className="text-caption-uppercase text-body">Quản trị viên cấp cao</div>
            <div className="text-title-md text-ink">Tổng quan nền tảng</div>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-xs">
            <IconButton
              icon="bell"
              variant="secondary"
              label="Thông báo"
              badge={notifCount > 0 ? (notifCount > 9 ? '9+' : notifCount) : undefined}
              onClick={() => nav('/admin/notifications')}
            />
            <Button variant="secondary" leadingIcon="chat" onClick={() => nav('/chat/inbox')}>
              Hỗ trợ
            </Button>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto p-base md:p-xl focus:outline-none">
          <Outlet />
        </main>
      </div>

      <Modal
        open={logoutConfirmOpen}
        onClose={() => setLogoutConfirmOpen(false)}
        title="Xác nhận đăng xuất"
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setLogoutConfirmOpen(false)} disabled={loggingOut}>
              Ở lại
            </Button>
            <Button
              variant="critical"
              size="sm"
              leadingIcon="logout"
              loading={loggingOut}
              onClick={handleLogout}
            >
              Đăng xuất
            </Button>
          </>
        }
      >
        <p className="text-body-sm text-body">
          Bạn có chắc chắn muốn đăng xuất khỏi cổng quản trị viên NomNom không?
        </p>
      </Modal>
    </div>
  );
}

function SidebarLinks({ collapsed, onItemClick }) {
  return (
    <nav className="flex-1 px-sm py-2 overflow-y-auto no-scrollbar">
      {links.map((l) => (
        <NavLink
          key={l.to}
          to={l.to}
          end={l.end}
          onClick={onItemClick}
          className={({ isActive }) =>
            clsx(
              'flex h-12 items-center gap-2 rounded-md px-sm text-button transition-colors',
              isActive ? 'bg-primary text-on-primary' : 'text-ink hover:bg-canvas-soft',
            )
          }
        >
          <Icon name={l.icon} size={16} />
          {!collapsed && <span>{l.label}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

function SidebarFooter({ currentAdmin, collapsed = false, onItemClick, onLogout }) {
  const name = currentAdmin?.name || 'Quản trị viên';
  const role = currentAdmin?.role || 'Quản trị';
  const avatar = currentAdmin?.avatar;

  return (
    <div className="border-t border-hairline p-sm space-y-2">
      <NavLink
        to="/app"
        onClick={onItemClick}
        className="flex h-10 items-center gap-2 rounded-md border border-hairline-strong bg-canvas-soft px-sm text-button text-ink transition-colors hover:bg-canvas hover:border-ink/40"
      >
        <Icon name="user" size={16} className="shrink-0" />
        {!collapsed && <span className="flex-1 truncate">Trang khách hàng</span>}
        {!collapsed && <Icon name="chevronRight" size={14} className="text-body shrink-0" />}
      </NavLink>
      <div className="flex items-center gap-sm">
        <Avatar src={avatar} name={name} />
        {!collapsed && (
          <div className="min-w-0 flex-1">
            <div className="text-body-sm font-semibold text-ink truncate">{name}</div>
            <div className="text-caption text-body truncate">{role}</div>
          </div>
        )}
        {!collapsed && (
          <IconButton
            icon="logout"
            size="sm"
            label="Đăng xuất"
            variant="ghost"
            className="text-body hover:bg-canvas hover:text-error transition-colors"
            onClick={onLogout}
          />
        )}
      </div>
    </div>
  );
}
