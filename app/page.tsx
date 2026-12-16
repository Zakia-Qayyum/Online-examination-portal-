import Script from "next/script";
export default function Page() {
  return (
    <>
      <main id="root" aria-live="off">
        <div className="loading">Opening ExamDesk…</div>
      </main>
      <Script src="/portal.js" strategy="afterInteractive" />
    </>
  );
}
