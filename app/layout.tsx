import "./globals.css";
export const metadata = {
  title: "ExamDesk | University examination portal",
  description:
    "Schedule examinations, submit answers and access published marks.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
