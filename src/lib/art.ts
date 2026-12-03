import type { ArtKind } from '@/types'

/** Ilustrasi bawaan menurut nama kategori (tebakan sederhana); foto unggahan menggantikannya. */
export function artFor(category: string): { art: ArtKind; color: string; accent: string } {
  const c = category.toLowerCase()
  if (/kopi|minum|jus|teh|susu/.test(c)) return { art: 'glass', color: '#9A6A45', accent: '#F4E6D4' }
  if (/roti|kue|dessert|pencuci/.test(c)) return { art: 'cake', color: '#C98B4B', accent: '#4A2C1A' }
  if (/camil|snack/.test(c)) return { art: 'chips', color: '#D8412F', accent: '#FFD66B' }
  if (/utama|makan|nasi|lauk/.test(c)) return { art: 'plate', color: '#C77D3A', accent: '#FFF1DC' }
  if (/harian|kebutuhan|rumah/.test(c)) return { art: 'sugar', color: '#E9E4D8', accent: '#C0392B' }
  return { art: 'bread', color: '#C98B4B', accent: '#4A2C1A' }
}
