import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
    title: 'Web3 Proof DAO｜証明くんを一緒に育てよう',
    description: '使ってみた感想も、こんな機能がほしいも。証明くんを一緒に育てる、無料参加のコミュニティ。アイデア・投票・活動の記録を、スマートフォンから。',
    icons: { icon: '/brand/tenchiai-dao-mark.png' },
};
export default function RootLayout({ children }: Readonly<{
    children: React.ReactNode;
}>) {
    return <html lang="ja"><body>{children}</body></html>;
}
