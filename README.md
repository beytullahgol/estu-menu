<div align="center">

<a href="https://beytullahgol.github.io/estu-menu/">
  <img src="./assets/banner.svg" alt="ESTÜ Yemekhane Menüsü" width="100%" />
</a>

<br /><br />

[![Canlı Uygulama](https://img.shields.io/badge/🍽️_Canlı_Menüyü_Aç-911D0E?style=for-the-badge)](https://beytullahgol.github.io/estu-menu/)
[![Kurulum Rehberi](https://img.shields.io/badge/📱_Telefonuna_Kur_(30_sn)-1C6B3A?style=for-the-badge)](https://beytullahgol.github.io/estu-menu/kurulum.html)
[![Takvime Ekle](https://img.shields.io/badge/📅_Takvime_Abone_Ol-2563EB?style=for-the-badge)](https://beytullahgol.github.io/estu-menu/kurulum.html#takvim)

<br />

[![Otomatik Güncelleme](https://github.com/beytullahgol/estu-menu/actions/workflows/collect_menu.yml/badge.svg)](https://github.com/beytullahgol/estu-menu/actions/workflows/collect_menu.yml)
![Platform](https://img.shields.io/badge/iOS_%26_Android-Uyumlu-181A1F?style=flat-square&logo=apple&logoColor=white)
![Maliyet](https://img.shields.io/badge/Tamamen-Ücretsiz_%26_Reklamsız-1C6B3A?style=flat-square)
![Bağımlılık](https://img.shields.io/badge/Sunucu_Yükü-Minimum-911D0E?style=flat-square)

</div>

---

## 👋 Bu Proje Ne İşe Yarar?

Her gün Eskişehir Teknik Üniversitesi’nin PDF ve web sayfalarını tek tek açmakla uğraşma!  
**ESTÜ Menü**, **Ana Yemekhane** ve **Akademik Kulüp** (fiyatlarıyla birlikte) yemek listelerini senin için otomatik okur ve telefonunda **uygulama, Siri Kestirmesi veya Takvim** olarak tek dokunuşta önüne getirir.

---

## 📱 Hangisi Sana Göre? (30 Saniyede Kur!)

Hiç teknik bilgi gerekmez. Aşağıdan sana en kolay geleni seç — [görsel kurulum sayfasında](https://beytullahgol.github.io/estu-menu/kurulum.html) her adımın **hareketli telefon ekranı anlatımı** var:

| Yöntem | Kimler İçin? | Kurulum Süresi | Ne Sağlar? | Hemen Başla |
| :--- | :--- | :---: | :--- | :---: |
| **🤖 Android Uygulama** | Android kullanıcıları | 10 sn | Tek tıkla ana ekrana kurulur, **internetsiz bile açılır** | [Kur →](https://beytullahgol.github.io/estu-menu/kurulum.html#android) |
| **🍎 iPhone Uygulama** | En zahmetsiz yol isteyen iPhone’lar | 15 sn | Safari’den 2 dokunuşla ana ekrana eklenir, çevrimdışı çalışır | [Kur →](https://beytullahgol.github.io/estu-menu/kurulum.html#ios) |
| **⚡ iPhone Kestirmesi** | *“Hey Siri, yemekte ne var?”* diyenler | 20 sn | **Sadece 2 kutucukla** Siri’den veya Kilit Ekranı’ndan anlık menü gör | [Kur →](https://beytullahgol.github.io/estu-menu/kurulum.html#kestirme) |
| **📅 Takvim Aboneliği** | Hiç uygulama açmak istemeyenler | 10 sn | Her iş günü 11:30–14:00 arası **Takvim’de otomatik görünür** | [Kur →](https://beytullahgol.github.io/estu-menu/kurulum.html#takvim) |

---

## ✨ Neden Hızlı ve Kesintisiz?

<div align="center">
  <img src="./assets/flow.svg?v=3" alt="ESTÜ Menü Çalışma Akışı" width="100%" />
</div>

- 🕊️ **Üniversite sunucusunu yormaz:** Ana Yemekhane PDF’i **ayda 1 kez**, Akademik Kulüp sayfası **haftada 1 kez** okunur. O ayın/haftanın menüsü yüklendikten sonra ESTÜ’ye **sıfır istek** gider.
- ⚡ **Sıfır gecikme & çevrimdışı:** Cloudflare Worker her istekte Türkiye saatine göre **anlık bugünü** sunar; PWA uygulaması tüm ayı telefonunda önbelleğe aldığı için internetsiz bile açılır.
- 💸 **%100 Ücretsiz & Reklamsız:** GitHub Pages, GitHub Actions ve Cloudflare Workers ile çalışır; takipçi, reklam veya üyelik yoktur.
- 🥗 **Net ve kullanışlı:** Ana Yemekhane’de etsiz yemekler rozetle vurgulanır, Akademik Kulüp yemeklerinin güncel fiyatları isteğe bağlı açılıp kapatılabilir.

---

## 🏛️ Resmi Veri Kaynakları

- 🍲 **Ana Yemekhane:** [ESTÜ SKS — Yemekhaneler](https://saglikkulturspor.eskisehir.edu.tr/tr/Icerik/Detay/yemekhaneler)
- 🍽️ **Akademik Kulüp:** [ESTÜ SKS — Akademik Kulüp Menüsü](https://saglikkulturspor.eskisehir.edu.tr/tr/Icerik/Detay/akademik-kulup#akp-menu)

---

<details>
<summary><b>👩‍💻 Geliştiriciler İçin: API/JSON Adresleri, Şema ve Yerel Çalıştırma</b> (tıkla ve aç)</summary>

<br />

### Hazır Veri Uç Noktaları

| Amaç | URL |
| :--- | :--- |
| **Anlık hazır metin (2 kutucuklu iPhone Kestirmesi)** | `https://estu-menu.beytullahgol.workers.dev/text` |
| **Anlık hazır metin — fiyatsız** | `https://estu-menu.beytullahgol.workers.dev/text?sade=1` |
| **Anlık günlük JSON (Cloudflare Worker, 0 gecikme)** | `https://estu-menu.beytullahgol.workers.dev/` |
| **Tüm ay & hafta takvimi (`YYYY-MM-DD`)** | `https://beytullahgol.github.io/estu-menu/data/calendar.json` |
| **Statik günlük JSON (GitHub Pages yedeği)** | `https://beytullahgol.github.io/estu-menu/data/menu.json` |
| **Otomatik Takvim Beslemesi (RFC 5545)** | `https://beytullahgol.github.io/estu-menu/estu-menu.ics` |

### `menu.json` / Worker JSON Alanları

| Alan | Açıklama |
| :--- | :--- |
| `status` | `ok`, `partial`, `not_published` veya `weekend_closed` |
| `date` / `isoDate` | `GG.AA.YYYY` ve `YYYY-MM-DD` tarih bilgisi |
| `shortcutText` | Kestirme/Siri için hazır formatlı metin (fiyatlı) |
| `shortcutTextSade` | Kestirme/Siri için hazır formatlı metin (fiyatsız) |
| `anaYemekhane` | Ana Yemekhane yemek listesi (`*` = etsiz) |
| `akademikKulup` | Akademik Kulüp sade yemek listesi |
| `akademikKulupFiyatli` | Akademik Kulüp fiyatlı liste (`"Güveç Çorbası — 115 ₺"`) |
| `akademikKulupFiyatlar` | Yemek adı → fiyat sözlüğü |
| `message` | Hafta sonu, tatil veya yayımlanmamış menü mesajı |

### Yerel Test & Çalıştırma

Toplayıcı yalnızca **Python 3 standart kütüphanesini** kullanır (`pip install` gerektirmez).

```bash
# Birim testlerini çalıştır (~0.01 sn, harici PDF gerektirmez)
python3 scripts/test_parser_v2.py

# Otomatik mod (eksik ay/hafta varsa yeniler, yoksa 0 ESTÜ isteği)
python3 scripts/collect_menu.py --mode auto

# Belirli bir günü test et (production menu.json'a dokunmaz)
python3 scripts/collect_menu.py --date 11.12.2026 --mode refresh --output data/test/11.12.2026.json
```

</details>
