<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="GitHub yıldızları" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="Toplam indirmeler" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="Son sürüm" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="Lisans: MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PR'lar memnuniyetle" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="Platform: macOS Apple Silicon ve Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <b>Türkçe</b> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">Kodlama ajanları için ses odaklı yerel çalışma alanı.</h2>

<p align="center">
  Açık kaynak ve yerel macOS uygulaması. Kendi Claude Code, Codex, Pi, OpenCode veya Antigravity CLI ajanlarınızı bağlayın; Mac üzerindeki herhangi bir uygulamadan sesle komut verin, izole Git worktree'lerde paralel sürüler çalıştırın ve gerçek terminal, tarayıcı, tasarım tuvali ve video düzenleyiciyle geliştirin.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Exec'i İndir</ins></a> &nbsp;·&nbsp; <a href="#kurulum"><ins>Terminal ile Kur →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="macOS üzerinde Exec Desktop: sesli arama kapsülü, izole Git worktree dizileri ve tarayıcı doğrulaması tamamlanmış Claude Code" width="960" />
</p>

## Özellikler

<table>
<tr>
<td width="50%" valign="middle">

### Her Uygulamadan Sesli Komut

Mac'inizin herhangi bir yerinde sol **Option** tuşunu basılı tutarak ajanınızla konuşun veya eller serbest mod için sol **Command** ekleyin. Yerel Rust ses motoru (`exec-audiod`) yankı giderme ve VAD ile çalışır ve yanıtlar sesli olarak oynatılır.

[Mimari →](../../docs/ARCHITECTURE.md) · [Masaüstü →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="Sol Option tuşuna basarak Exec sesli asistanını başlatma" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Sistem Genelinde Dikte

Herhangi bir editör, tarayıcı veya terminalde sol **Control** tuşunu basılı tutun ve konuşun. Exec temiz teknik metni doğrudan imlecinize yazar ve geçmişi yerelde tutar.

[Masaüstü →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="Sol Control tuşu ile imlece doğrudan teknik dikte" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Her Ajan Yan Yana

Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot ve fazlasını tek konsolda çalıştırın. Her görev izole kendi Git worktree'sine sahip olduğundan düzenlemeler asla çakışmaz.

[Sistem →](../../docs/architecture/system.md) · [Güvenlik →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="İzole Git worktree sekmelerinde paralel çalışan Claude Code, Codex ve Pi" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Ajan Sürüsü Orkestrasyonu

Karmaşık bir işi koordinatör ajana verin. MCP orkestrasyon araçlarıyla işi birden fazla işçiye böler, her birini izole worktree'de takip eder ve sonuçları birleştirir.

[Yetkilendirme →](../../docs/architecture/delegation/README.md) · [Sözleşme →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="Dört ajan arasında görevi bölen koordinatör görünümü" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Kişisel Botlar

Depo dışında zamanlanmış veya isteğe bağlı çalışan arka plan ajanlarıdır. İşlerini arkada tamamlar ve size ihtiyaç duyduklarında kendi sohbetlerinden rapor verirler.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="Arka planda çalışan kişisel bot listesi" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

Sohbetinizin yanında sonsuz programlanabilir bir tuval üzerinde ekranlar tasarlayın. Ajanlar 24 MCP aracıyla düzenlenebilir çerçeveler çizer, `.fig` / `.pen` içe aktarır ve temiz JSX/Tailwind üretir.

[Tasarım Sistemi →](../../docs/architecture/design-system.md) · [Harici MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="Exec Canvas üzerinde düzenlenebilir mobil arayüzlerle bölünmüş görünüm" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Dahili Video Düzenleyici

Çok kanallı zaman çizelgesi üzerine yerleştirilmiş yapay zeka sohbeti ile ürün videoları hazırlayın. Kurguyu tarif edin, klipleri ve müziği yerleştirsin, kareleri önizleyin ve dışa aktarın.

[Harici MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="Çok kanallı zaman çizelgesi ile Exec Video Düzenleyici" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Ajan Kontrollü Tarayıcı

Ajanlar yerel uygulamanızı dahili tarayıcıda açıp mobil görünümleri test eder ve tek tıkla DOM öğelerini sohbete aktarır.

[MCP Sözleşmesi →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="Mobil görünüm ve öğe denetimi yapan dahili tarayıcı" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Yerel PTY Terminalleri

CLI ajanlarını ve yerel geliştirme sunucularını yönetilen sohbetlerle aynı Git worktree ve dosyaları paylaşan gerçek PTY terminallerinde çalıştırın.

[IPC Sözleşmesi →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="Aynı worktree'yi paylaşan PTY terminalinde Codex CLI" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Markdown Planları

Deponuzdaki Markdown plan dosyalarıyla desteklenen görsel pano üzerinden tüm adımları takip edin.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Markdown kontrol listeleriyle senkronize plan panosu" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Yerel Bellek

Ajanlar proje derslerini yerel Markdown notları (`~/exec/memory/personal/`) olarak kaydeder; kaydedilmeden önce fark önizlemesi sunar.

[Bellek →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="Aranabilir yerel bellek notları ve önizleme ekranı" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Otonom Hedef Döngüleri (Loops)

Tekrarlayan kontrolleri veya uzun soluklu hedefleri planlayın; ajan hedefe ulaşana kadar kendi worktree'sinde çalışıp rapor verir.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md) · [Sözleşme →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Otonom döngüleri izleyen Loops konsolu" width="100%" /></picture></a>
</td>
</tr>
</table>

**Ayrıca pakette:**

- **[Harici MCP Sunucusu](../../docs/contracts/external-mcp.md):** Cursor, Antigravity veya Claude Code üzerinden Exec Canvas ve Video araçlarına bağlanın.
- **[Canlı Artifaktlar](../../docs/architecture/intelligent-ui.md):** Sohbet yanında sanal alan içinde etkileşimli HTML raporları ve grafikler görüntüleyin.
- **[Birleşik MCP Araç Merkezi](../../docs/contracts/mcp.md):** Tüm ajanlar için tek ortak `browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*` arayüzü.
- **[SSH Uzak Ana Bilgisayarlar](../../docs/operations/ssh-hosts-ubuntu.md):** Ubuntu 24.04 SSH makinelerini bağlayıp kodun bulunduğu yerde ajan çalıştırın.
- **[Kaynak Kontrolü ve İncelemeler](../../docs/contracts/source-control.md):** Satır içi diff inceleme, çoklu ajan kod değerlendirmesi ve PR hazırlığı.
- **[Gizlilik ve Keychain Güvenliği](../../docs/architecture/security.md):** `EXEC_OSS_MODE=true` ile tamamen yerel kullanım, macOS Anahtar Zinciri depolama, otomatik log sansürleme ve `DO_NOT_TRACK=1`.

---

## Desteklenen Ajanlar

<p>
  <a href="https://docs.anthropic.com/en/docs/claude-code/getting-started"><kbd><img src="../../docs/assets/harnesses/claude-code.png" alt="Claude Code" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://help.openai.com/en/articles/11096431"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="../../assets/harnesses/codex-dark.png" /><img src="../../assets/harnesses/codex.png" alt="Codex" width="16" valign="middle" /></picture> Codex</kbd></a> &nbsp;
  <a href="https://pi.dev/docs/latest/quickstart"><kbd><img src="../../assets/harnesses/pi.svg" alt="Pi" width="16" valign="middle" /> Pi</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/"><kbd><img src="../../docs/assets/harnesses/opencode.png" alt="OpenCode" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="../../assets/harnesses/antigravity-cli.png" alt="Antigravity" width="16" valign="middle" /> Antigravity</kbd></a> &nbsp;
  <a href="https://docs.cursor.com/en/cli/overview"><kbd><img src="../../docs/assets/harnesses/cursor.png" alt="Cursor" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="../../assets/harnesses/copilot-dark.png" /><img src="../../assets/harnesses/copilot.png" alt="GitHub Copilot" width="16" valign="middle" /></picture> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://docs.x.ai/build/overview"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="../../assets/harnesses/grok-build-dark.svg" /><img src="../../assets/harnesses/grok-build.svg" alt="Grok Build" width="16" valign="middle" /></picture> Grok Build</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/kimi-code-cli/guides/getting-started.html"><kbd><img src="../../docs/assets/harnesses/kimi-code.png" alt="Kimi Code" width="16" valign="middle" /> Kimi Code</kbd></a> &nbsp;
  <a href="https://hermes-agent.nousresearch.com/docs/user-guide/cli"><kbd><img src="../../docs/assets/harnesses/hermes.png" alt="Hermes" width="16" valign="middle" /> Hermes</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="../../assets/harnesses/muse-code.png" alt="Muse Code" width="16" valign="middle" /> Muse Code</kbd></a> &nbsp;
  <a href="https://omp.sh"><kbd><img src="../../assets/harnesses/omp.svg" alt="OMP" width="16" valign="middle" /> OMP</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="../../assets/harnesses/qwen-code.png" alt="Qwen Code" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="../../assets/harnesses/mistral-vibe.png" alt="Mistral Vibe" width="16" valign="middle" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="../../assets/harnesses/droid.svg" alt="Droid" width="16" valign="middle" /> Droid</kbd></a> &nbsp;
  <kbd><img src="../../docs/assets/harnesses/prime-agent.png" alt="Prime Agent" width="16" valign="middle" /> Prime Agent</kbd> &nbsp;
  <kbd>+ tüm ACP / CLI ajanları</kbd>
</p>

---

## Kurulum

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

- **[execlabs.tech üzerinden indirin](https://execlabs.tech/desktop)** · [Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg)

> **Manuel DMG indirme notu:** Yapılar henüz Apple noter onaylı değildir; yukarıdaki terminal kurulumunu kullanın veya Uygulamalar'a taşıdıktan sonra `xattr -dr com.apple.quarantine /Applications/Exec.app` çalıştırın.

---

## Geliştirme

Tam mimari ve katkıda bulunma rehberi: [`docs/INDEX.md`](../../docs/INDEX.md), [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md), [CONTRIBUTING.md](../../CONTRIBUTING.md), [`AGENTS.md`](../../AGENTS.md).

```bash
make install && cp .env.example .env && make engine && make dev
bash scripts/agents/agent-verify
```

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Exec katkıda bulunanlar" />
</a>

## Lisans

[MIT Lisansı](../../LICENSE).
