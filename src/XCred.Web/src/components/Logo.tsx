/** The XCred mark. Shares public/favicon.svg so the tab icon and in-app logo cannot drift apart. */
export default function Logo({ className }: { className?: string }) {
  return <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className={className} />;
}
