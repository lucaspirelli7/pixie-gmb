/**
 * The square mark at the left of the brand name. An agency's logo wins; the default Pixie brand shows the atom
 * (the favicon of estudiopixie.com.ar, on its black tile); otherwise the agency's initial on the brand colour.
 */
export function BrandMark({
  logoUrl,
  markUrl,
  mark,
  className = "rounded-[9px] text-[17px]",
}: {
  logoUrl: string | null;
  markUrl?: string | null;
  mark: string;
  className?: string;
}) {
  if (logoUrl) {
    // eslint-disable-next-line @next/next/no-img-element -- agency-supplied https URL, not optimised by next/image
    return <img src={logoUrl} alt="" className="h-8 w-auto" />;
  }
  if (markUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- small static mark, same file as the favicon
      <img src={markUrl} alt="" width={32} height={32} className={`size-8 shrink-0 bg-black object-cover ${className}`} />
    );
  }
  return (
    <span
      aria-hidden
      className={`flex size-8 shrink-0 items-center justify-center bg-brand font-display font-extrabold text-brand-foreground ${className}`}
    >
      {mark}
    </span>
  );
}
