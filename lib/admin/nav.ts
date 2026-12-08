/**
 * Admin sidebar. Each item is shown only if the viewer has `permission`.
 * Adding a page = add an entry here (and a resource config or a page file).
 */
export type AdminNavItem = { href: string; label: string; icon: string; permission: string }; // '' = every staff member
export type AdminNavGroup = { label: string; items: AdminNavItem[] };

export const ADMIN_NAV: AdminNavGroup[] = [
  {
    label: 'Today',
    items: [
      { href: '/', label: 'Overview', icon: 'LayoutDashboard', permission: 'dashboard.read' },
      { href: '/plan', label: 'Day plan', icon: 'ClipboardList', permission: 'deliveries.read' },
      { href: '/cook-sheet', label: 'Cook sheet', icon: 'ChefHat', permission: 'cooksheet.read' },
      { href: '/capacity', label: 'Capacity', icon: 'Gauge', permission: 'deliveries.read' },
      { href: '/cook-book', label: 'Cook book', icon: 'BookMarked', permission: 'menu.read' },
      { href: '/deliveries', label: 'Deliveries', icon: 'Bike', permission: 'deliveries.read' },
    ],
  },
  {
    label: 'Kitchen stock',
    items: [
      { href: '/stock', label: 'Buy list', icon: 'ShoppingCart', permission: 'stock.read' },
      { href: '/stock/levels', label: 'Stock & count', icon: 'Package', permission: 'stock.read' },
      { href: '/stock/bills', label: 'Kitchen bills', icon: 'ReceiptText', permission: 'stock.read' },
    ],
  },
  {
    label: 'Sales',
    items: [
      { href: '/orders', label: 'Orders & payments', icon: 'Receipt', permission: 'orders.read' },
      { href: '/subscriptions', label: 'Subscriptions', icon: 'CalendarRange', permission: 'subscriptions.read' },
      { href: '/customers', label: 'Customers', icon: 'Users', permission: 'customers.read' },
      { href: '/leads', label: 'Leads', icon: 'PhoneCall', permission: 'customers.read' },
      { href: '/trials', label: 'Trials', icon: 'Gift', permission: 'customers.read' },
      { href: '/partners', label: 'Partners', icon: 'Dumbbell', permission: 'customers.read' },
      { href: '/enquiries', label: 'Enquiries', icon: 'Inbox', permission: 'enquiries.read' },
    ],
  },
  {
    label: 'Money',
    items: [
      { href: '/finance', label: 'Revenue & profit', icon: 'TrendingUp', permission: 'finance.read' },
    ],
  },
  {
    label: 'Menu & catalog',
    items: [
      { href: '/menu', label: 'Menu calendar', icon: 'CalendarDays', permission: 'menu.read' },
      { href: '/menu/dishes', label: 'Dishes', icon: 'Utensils', permission: 'menu.read' },
      { href: '/custom-box', label: 'Custom box', icon: 'Salad', permission: 'menu.read' },
      { href: '/addons', label: 'Sides & drinks', icon: 'CupSoda', permission: 'catalog.read' },
      { href: '/plans', label: 'Plans & pricing', icon: 'Tags', permission: 'pricing.read' },
      { href: '/coupons', label: 'Coupons', icon: 'Ticket', permission: 'coupons.read' },
      { href: '/zones', label: 'Delivery zones', icon: 'MapPin', permission: 'zones.read' },
    ],
  },
  {
    label: 'Content',
    items: [
      { href: '/blog', label: 'Blog', icon: 'Newspaper', permission: 'blog.read' },
      { href: '/faqs', label: 'FAQs', icon: 'HelpCircle', permission: 'content.read' },
      { href: '/reviews', label: 'Reviews', icon: 'Star', permission: 'reviews.read' },
    ],
  },
  {
    label: 'Admin',
    items: [
      { href: '/staff', label: 'Staff & roles', icon: 'ShieldCheck', permission: 'staff.manage' },
      { href: '/settings', label: 'Settings', icon: 'Settings', permission: 'settings.read' },
      { href: '/activity', label: 'Activity log', icon: 'History', permission: 'activity.read' },
      { href: '/guide', label: 'Guide', icon: 'BookOpen', permission: '' },
    ],
  },
];
