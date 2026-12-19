/**
 * WhatsApp handoff: many Indian and overseas customers prefer WhatsApp. Finds an international
 * phone number in the mail (usually the signature) and builds a wa.me link with a short opener.
 */
export function findPhone(text: string): string | null {
  // only numbers written with a country code (+91…, +1…, 0044…), to avoid order ids and prices
  const re = /(?:\+|\b00)(\d[\d\s().-]{7,17}\d)/g;
  for (const m of text.slice(-4000).matchAll(re)) {
    const digits = m[1].replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 15) return digits;
  }
  return null;
}

export function whatsappLink(phone: string, name: string | null, subject: string | null) {
  const first = (name ?? "").trim().split(/\s+/)[0];
  const text = `Hi${first ? ` ${first}` : ""}, this is regarding your email${subject ? ` “${subject.slice(0, 80)}”` : ""}.`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}
