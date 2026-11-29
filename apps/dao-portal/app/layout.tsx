import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
    title: 'Web3 Proof DAO｜参加と共創',
    description: '証明を、点から線へ。証明くんを一緒に育てる、提案・投票・貢献記録のための参加ポータル。',
};
export default function RootLayout({ children }: Readonly<{
    children: React.ReactNode;
}>) {
    return <html lang="ja"><body>{children}</body></html>;
}
