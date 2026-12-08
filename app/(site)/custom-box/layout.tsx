import { pageMetadata } from '@/lib/seo/page-metadata';

// page.tsx is a client component, so its metadata lives here.
export const metadata = pageMetadata({
  title: 'Build Your Own High-Protein Bowl in Coimbatore',
  description: 'Pick your chicken or paneer, salad, rice or millet and eggs, in the grams you want. Fresh bowls delivered in Coimbatore, from ₹189.',
  path: '/custom-box',
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
