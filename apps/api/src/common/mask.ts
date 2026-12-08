/** "Siti Rahma" → "Si** Ra***": shows who, not the full identity. */
export const maskName = (name: string) => name.split(/\s+/).filter(Boolean).map((part) => `${part.slice(0, 2)}${'*'.repeat(Math.max(1, part.length - 2))}`).join(' ');

/** 081234567890 → 0812****890 */
export const maskPhone = (phone: string | null) => (phone ? `${phone.replace(/\D/g, '').slice(0, 4)}****${phone.replace(/\D/g, '').slice(-3)}` : null);
