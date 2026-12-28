# EcoNode: PlastiCraft Kiosk

> **Drop a bottle. Get points. Hold something made from it.**
> Touchscreen prototype by **Team EcoNode**, Universiti Teknologi Malaysia (UTM)

---

## What this is

PlastiCraft is one automated kiosk for PET drink bottles. You take the cap and label off and drop the bottle in. The kiosk checks it, weighs it, rinses it, cuts it into one long strip, and heat-pulls the strip through a nozzle at about 240 °C to make 3D-printer filament. You get **1 point per gram**. At **1,000 points** the kiosk prints you an item, with a QR tag that shows how many of your bottles went into it.

This repo holds the **touchscreen UI/UX prototype**: a clickable model of the kiosk screen and the hardware around it (bottle slot, phone QR reader, print pickup door).

## Run it

No install and no build step.

1. Clone or download the repo:
   ```bash
   git clone https://github.com/looiyuxiang/EcoNode.git
   cd EcoNode
   ```
2. Open `index.html` in a browser, or run a small local server:
   ```bash
   python -m http.server 8000
   # then open http://localhost:8000
   ```

Fonts and the QR code library load from the web. Offline, the page still works: it falls back to system fonts and a drawn stand-in for the QR.

## The screens

<p>
<img src="docs/screens/01-welcome.png" width="200" alt="Welcome screen">
<img src="docs/screens/07-account.png" width="200" alt="Your account screen">
<img src="docs/screens/08-accepted.png" width="200" alt="Bottle accepted screen">
<img src="docs/screens/06-ready.png" width="200" alt="Print ready screen">
</p>

| # | Screen | What the user does |
| :- | :--- | :--- |
| 0 | Welcome | Picks **Use my points QR** or **Start as guest**. "How does it work?" shows the six steps. |
| 0b | Points QR | Holds their phone QR under the reader. |
| 0c | Your account | Signed-in users see their points on a spool ring and choose **Print with my points** (if they have 1,000) or **Drop bottles**. No bottle is needed to print. |
| 1 | Get it ready | Empties the bottle, takes the cap and label off. |
| 2 | Drop it in | The slot opens. Bottle goes in neck first. |
| 3 | Checking | Camera and scale check: PET, cap off, label off, empty. Ticks appear one by one. |
| 3b | Not this time | Shows which check failed, a friendly reason and what to do (cap on, label on, drink inside, not PET). The bottle is handed back. |
| 4 | Points | `+grams` points count up with a burst of paper confetti. The spool ring fills toward the next print, and a live strip shows where the bottle is now. |
| 5 | Summary | Totals, a live view of what the bottles are doing (rinse, cut strip, heat-pull, spool), progress to the next print. Guests get a one-time QR to claim their points. |
| 6 | Pick a print | Keychain, phone stand or cable clips for 1,000 points. |
| 7 | Printing | Printer progress and a preview of the QR tag ("N of your bottles went into this"). |
| 8 | Ready | The pickup door lights up. Tap it, or "I've got it". |
| 9 | Thank you | Goes back to the start after 8 seconds. |

Also built in: a **Help** sheet on every step, a step tracker (Ready, Drop, Check, Points), a **"Still there?"** idle timeout, and a status bar with the user's points, the machine state and the time in Malaysia.

## Demo remote

The panel beside the kiosk stands in for hardware you cannot click in a browser. Its **Next** box always tells the presenter what to tap, and the group that works right now is outlined.

- **Drop a bottle**: clean 500 ml, clean 1.5 L, cap still on, label still on, drink left inside, takeaway cup. These only work when the slot is open (screen 2). Tapping the open slot on the kiosk also drops a clean 500 ml bottle.
- **Show my points QR at the reader**: signs in the sample account on the Points QR screen. It also signs in by itself after 5 seconds.
- **Show "Still there?"** and an optional 60-second auto idle timeout.
- **Reset**: clears everything, including the machine.

Honest data notes:

- Bottle weights in the demo panel (about 18 g and 32 g) are typical values, not our measurements. On the real kiosk the load cell weighs each bottle.
- The member account `A23EC0xxx` with 1,240 points is sample data, so you can show printing straight after login.
- Machine steps and printing run at demo speed, not real speed. No timings or test results are shown.

## Design

The look follows the PlastiCraft pitch deck: cut paper on kraft, masking tape, slightly rotated notes and hand-lettered headings. The torn paper, tape, collage and plastic-bottle fish are the same images the deck uses (in `assets/img`). Motion is small and purposeful: numbers count up, the spool ring fills, scraps of paper burst when a bottle is accepted or a print is ready, and the fish drift slowly in the background. All of it turns off when the device asks for reduced motion.

| Token | Colour |
| :--- | :--- |
| Kraft | `#CFC2AB` |
| Cream | `#F2EBDB` |
| Green | `#2F6844` |
| Mustard | `#E0AE2E` |
| Ocean | `#0F3A46` |
| Ink | `#2A2620` |

Type: **Gochi Hand** for headings, **Nunito Sans** for text. Buttons are at least 60 px tall on the kiosk screen, with a thick ink border so they read as stickers you can press.

## Files

```
index.html          the page: kiosk cabinet, screen and demo panel
css/kiosk.css       all styles
js/kiosk.js         screens, flow and the machine ticker (plain JavaScript)
js/hardware.js      links the page to the real ESP32 over USB (Web Serial, Chrome or Edge)
hardware/S1-S5      ESP32 sketches, step by step: blink, scale, gate, heater, full kiosk
assets/img/         torn paper, tape, collage and bottle-fish images from the deck
docs/screens/       screenshots of the prototype
archive/index-v1.html   the first prototype, kept for reference
```

---

## 👥 Team EcoNode

| Role | Name | Affiliation |
| :--- | :--- | :--- |
| **Team Lead & Prototype Developer** | Looi Yu Xiang | Universiti Teknologi Malaysia (UTM) |
| **Team Member** | Khadijah Hedrah binti Rahhil @ Abd Rahim | Universiti Teknologi Malaysia (UTM) |
| **Team Member** | Nur Aisyah Sofea binti Ismail | Universiti Teknologi Malaysia (UTM) |
| **Team Member** | Iman binti Mohamad Zelman | Universiti Teknologi Malaysia (UTM) |
| **Team Member** | Phua Yu Cheng | Universiti Teknologi Malaysia (UTM) |

*Developed for the **UTM Global Sustainability Challenge (GSC) 2026**.*
