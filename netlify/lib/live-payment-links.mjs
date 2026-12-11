// Existing Tigris Beats LLC Payment Links. Their paid Checkout Sessions carry
// service metadata and return to the same site after Stripe confirms payment.
const studioLinks = {
  2: 'https://book.stripe.com/5kQ28sbSx5u85qX1GC4wM03',
  3: 'https://book.stripe.com/fZu5kEe0F8Gk6v14SO4wM0e',
  4: 'https://book.stripe.com/9B628s8Glg8MdXtclg4wM0f',
  5: 'https://book.stripe.com/14A7sM5u9g8MdXt2KG4wM0h',
  6: 'https://book.stripe.com/7sYfZi2hX9KoaLhdpk4wM0m',
  7: 'https://book.stripe.com/fZu00kcWB8Gkg5B1GC4wM0n',
  8: 'https://book.stripe.com/7sY28sf4J8Gk9Hd3OK4wM0i',
  9: 'https://book.stripe.com/4gM9AUe0FaOs6v1clg4wM0k',
  10: 'https://book.stripe.com/9B66oI9Kpf4Ig5B4SO4wM0j',
  11: 'https://book.stripe.com/7sYeVe2hX4q4aLhfxs4wM0l',
  12: 'https://book.stripe.com/00w00kg8N9KoaLh8504wM0g',
};
const audioLinks = {
  mixing: 'https://buy.stripe.com/4gM6oI5u91dS1aH0Cy4wM01',
  mastering: 'https://buy.stripe.com/00waEY6ydcWA2eLclg4wM02',
};

export function livePaymentLink(service, hours, email) {
  const base = service === 'studio' ? studioLinks[hours] : audioLinks[service];
  if (!base) return null;
  const url = new URL(base);
  if (email) url.searchParams.set('prefilled_email', email);
  return url.href;
}
