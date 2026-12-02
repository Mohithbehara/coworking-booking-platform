import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "Common Ground | Desk booking",
  description: "Reserve desks at Common Ground coworking.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
