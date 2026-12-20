# JP Dual Subs 字

A Chrome extension for learning Japanese from videos. It shows **Japanese and English subtitles together**, colour-coded by what each part of the sentence does, with readings over the kanji and meanings when you hover a word.

- **Japanese + English at once**, kept in sync
- **Furigana** (hiragana readings) over kanji
- **Colours by job in the sentence**: red = topic (は), green = the main word, blue = the ending (です, ます, ない…), orange = object (を). More colours unlock as you learn more particles.
- **Hover any word** to see its meaning and how it's been conjugated (知りたい → *to know* + *want to*)
- **Step mode** pauses after every line so you can read at your own pace
- **My patterns** collects real lines from what you watch for each grammar pattern you're learning
- Works on **YouTube** (videos with Japanese captions) and on many other video sites that offer Japanese and English subtitles

## Install (about 2 minutes, Chrome or another Chromium browser)

1. On this page, click the green **Code** button → **Download ZIP**.
2. Unzip it, and move the `jp-dual-subs` folder somewhere you'll keep it (for example your Documents folder). Chrome runs the extension from this folder, so don't delete it.
3. In Chrome, go to `chrome://extensions` (type it into the address bar).
4. Turn on **Developer mode** (switch in the top-right corner).
5. Click **Load unpacked** and choose the `jp-dual-subs` folder.
6. Done. Open a YouTube video that has Japanese captions and press play.

Optional but recommended: install **[Yomitan](https://chromewebstore.google.com/detail/yomitan/likgccmbimhjbgkjambclfkhldnlhbnn)** and add a Japanese dictionary in its settings. Then **Shift + hover** a word for a full dictionary entry.

## Using it

- Move the mouse over the video and click the **字** button (top-left) for all the options: step mode, furigana, romaji, colours, text size, position and timing.
- **Hover** a word to see its meaning under it. **Shift + hover** for Yomitan.
- Hover any button in the 字 panel to see its keyboard shortcut (⌥/Alt + a key).
- **YouTube:** the extension switches Japanese captions on by itself and fetches the English ones (or YouTube's auto-translation if the video has no English captions). Videos without Japanese captions are left alone.
- **Other sites:** if the subtitles don't appear on their own, switch the player's captions to Japanese and then English once.

## Japanese subtitles when a site only has English

If a video site has English subtitles but no Japanese ones, the extension can fetch Japanese subtitles for anime from **[Jimaku](https://jimaku.cc)**, a free community collection:

1. Make a free account at jimaku.cc and copy your **API key** from your account page.
2. Open the **字** panel on any video, scroll to **Japanese from Jimaku**, paste the key and click **Save**. It's stored only in your browser.
3. From then on, when an episode has English but no Japanese, the extension searches Jimaku for the show and episode by itself and lines the Japanese up with the English.

If it picks the wrong show or file, choose another from the drop-downs in the same section. Not every episode is on Jimaku; popular and recent shows are best covered.

## Updating

Download the ZIP again, replace the old folder's contents with the new ones, then click the circular reload arrow on JP Dual Subs in `chrome://extensions` and refresh the video page.

## If something doesn't work

Open the 字 panel and click **Copy debug info** (bottom), then send it to whoever shared this with you.

## Credits and licences

This project is licensed under the **GNU GPL v3** (see `LICENSE`), because it includes code from Yomitan. It bundles:

- **Yomitan**'s Japanese conjugation rules (`yomi/`), GPL-3.0, from [yomidevs/yomitan](https://github.com/yomidevs/yomitan). See `yomi/LICENSE-yomitan.txt`.
- **kuromoji.js** word splitter (`lib/kuromoji.js`, `dict/`), Apache-2.0, including the **mecab-ipadic** dictionary. See `licenses/kuromoji-LICENSE-2.0.txt` and `licenses/kuromoji-NOTICE.md`.
- **Word meanings** (`gloss.json`), shortened from [@langle/ja-en](https://www.npmjs.com/package/@langle/ja-en), which is built from **JMdict** (© EDRDG) and English Wiktionary. CC BY-SA 4.0. See `licenses/gloss-CC-BY-SA-4.0.txt`.
