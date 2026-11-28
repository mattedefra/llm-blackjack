// Casino chips as SVG.

export const DENOMS = [500, 100, 25, 5] as const;
const COLORS: Record<number, { body: string; stripe: string; text: string }> = {
  5: { body: '#e63950', stripe: '#fff3f0', text: '#fff' },
  25: { body: '#22a06b', stripe: '#eafff4', text: '#fff' },
  100: { body: '#26232e', stripe: '#ffd447', text: '#ffd447' },
  500: { body: '#8a3ffc', stripe: '#ffe6ff', text: '#fff' },
};

export function Chip({ value, size = 44, onClick, disabled, title }: { value: number; size?: number; onClick?: () => void; disabled?: boolean; title?: string }) {
  const c = COLORS[value] ?? COLORS[5]!;
  const el = (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden={!onClick}>
      <circle cx="50" cy="50" r="47" fill={c.body} stroke="#1a1020" strokeWidth="5" />
      <circle cx="50" cy="50" r="40" fill="none" stroke={c.stripe} strokeWidth="9" strokeDasharray="13 13.4" />
      <circle cx="50" cy="50" r="28" fill={c.body} stroke={c.stripe} strokeWidth="3" />
      <text x="50" y="59" textAnchor="middle" fontSize={value >= 100 ? 24 : 28} fontFamily="'Luckiest Guy', sans-serif" fill={c.text}>
        {value}
      </text>
    </svg>
  );
  if (!onClick) return el;
  return (
    <button className="chip-btn" onClick={onClick} disabled={disabled} title={title ?? `Add $${value}`}>
      {el}
    </button>
  );
}

/** Break an amount into chips, largest first (at most `max` chips drawn). */
export function chipsFor(amount: number, max = 8): number[] {
  const out: number[] = [];
  let left = Math.floor(amount);
  for (const d of DENOMS) {
    while (left >= d && out.length < max) {
      out.push(d);
      left -= d;
    }
  }
  if (out.length === 0 && amount > 0) out.push(5);
  return out;
}

/** A stack of chips for a bet, with the amount underneath. */
export function ChipStack({ amount, label }: { amount: number; label?: string }) {
  if (amount <= 0) return null;
  const chips = chipsFor(amount).reverse();
  return (
    <div className="chip-stack">
      <div className="chip-pile" style={{ height: 34 + chips.length * 5 }}>
        {chips.map((v, i) => (
          <div key={i} className="chip-in-pile" style={{ bottom: i * 5 }}>
            <Chip value={v} size={34} />
          </div>
        ))}
      </div>
      <div className="chip-amount">{label ?? `$${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`}</div>
    </div>
  );
}
