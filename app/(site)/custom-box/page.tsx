import { BowlBuilder } from '@/components/custom/BowlBuilder';

/** Build your own bowl: pick the items and grams, then check out. */
export default function CustomBoxPage() {
  return (
    <main className="min-h-[calc(100vh-70px)] bg-paper">
      <BowlBuilder />
    </main>
  );
}
