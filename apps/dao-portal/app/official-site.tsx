'use client';

import { useRef, useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';

const OFFICIAL_SITE_URL = 'https://tennchiai.com/';

export default function OfficialSite() {
  const urlRef = useRef<HTMLInputElement>(null);
  const [copyMessage, setCopyMessage] = useState('');

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(OFFICIAL_SITE_URL);
      setCopyMessage('公式サイトのURLをコピーしました。');
    } catch {
      urlRef.current?.focus();
      urlRef.current?.select();
      setCopyMessage('URLを選択しました。長押ししてコピーできます。');
    }
  }

  return <section className="official-site-view card" aria-label="証明くん公式サイトの表示">
    <div className="official-site-toolbar">
      <label className="official-site-address"><span>公式サイトのURL</span><input ref={urlRef} aria-label="公式サイトのURL" value={OFFICIAL_SITE_URL} readOnly onFocus={event => event.currentTarget.select()} /></label>
      <div className="official-site-actions">
        <a className="button secondary small" href={OFFICIAL_SITE_URL} target="_self"><ExternalLink size={17} />直接開く</a>
        <button className="button secondary small" type="button" onClick={() => void copyUrl()}><Copy size={17} />URLをコピー</button>
      </div>
      {copyMessage && <p className="official-site-copy-message" role="status">{copyMessage}</p>}
    </div>
    <iframe className="official-site-frame" src={OFFICIAL_SITE_URL} title="証明くん公式サイト" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
    <p className="official-site-help">表示されない場合は「直接開く」を押してください。URLをコピーして、Safariなどのブラウザーで開くこともできます。</p>
  </section>;
}
