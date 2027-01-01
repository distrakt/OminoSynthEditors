# Omino Synth Editors

![Web MIDI: Chrome | Edge](https://img.shields.io/badge/Web_MIDI-Chrome_%7C_Edge-blue?logo=midi&logoColor=white)

These are completely free, open source, web browser synthesizer patch editors. It’s got a handful already… and more can be readily added (see below).

## Why you will love it:
- Zero install, access to all those tricky parameters in one go
- Visually-friendly presentation
- Seamless integration with librarian features, the best you’ve seen
- Targeted towards synthesizer sound creation
- Once you experience **Qwerty Play** you will demand it everywhere

- **Why you might not?**
  - If your hobby is organizing a truly vast library of presets, other tools may serve better.
  - In the mission of visual friendliness, we use abundant screen space.

## Try it! ##
**[Launcher for all editors →](https://distrakt.github.io/OminoSynthEditors/)**
- [Sequential Circuits MAX](https://distrakt.github.io/OminoSynthEditors/Max/)
- [Oberheim Matrix-1000](https://distrakt.github.io/OminoSynthEditors/Matrix1000/)
- [Behringer Pro-800](https://distrakt.github.io/OminoSynthEditors/Pro800/)
- [Behringer DeepMind 12](https://distrakt.github.io/OminoSynthEditors/DeepMind12/)
- [Waldorf Blofeld](https://distrakt.github.io/OminoSynthEditors/Blofeld/)
- [Kawai K4/K4r](https://distrakt.github.io/OminoSynthEditors/K4r/)
- [Kawai XD-5](https://distrakt.github.io/OminoSynthEditors/XD5/)
- [Roland JP-8000](https://distrakt.github.io/OminoSynthEditors/JP8000/)

## Introduction ##
![](./images/screenshot1.jpg)

The top banner lets you set the MIDI connections. The main 30 to 40 **Hero** controls are in the main window, all the rest are below in the  **Deep Dive** drawer. While you edit live, you can press A-Z and 0-9 on your computer keyboard to play notes polyphonically. (_Qwerty Play is so much nicer than a picture of a keyboard!_)

The left sidebar is a __Patch Group__ where you can work on 16-20 patches at a time, associated with a range of slots on the synth. That red dot in the right column of dots in the screenshot says, “This patch was edited but not stored to a slot yet.” It will always warn you before overwriting a slot, fear not. You can store one at a time, or the whole Group. The left column of dots shows which haven’t been updated to your disk file. You don’t have to use a file at all though.

## How To Add Your Synth (with ai)

This patch-editing framework has been lovingly crafted by a human who cares about the user experience. To this end, the codebase is rigorously constructed to separate each synth’s driver code from the application’s editor UI and framework. As a result, it is ideally set up for your ai to add your synth.

Here’s how. Get the MIDI reference manual for your synth, usually an old scanned PDF. Download or fork this repo, and put it on a local directory. Serve it locally. On Mac terminal,  `./run.sh` will do it. Or `python3 -m http.server 8000` in your shell of choice.

And tell your ai this:

~~~
In the root of the directory read AGENTS.md. 
I've just uploaded the PDF for a new synth. 
Please follow all the rules and implement this new synth.
~~~

It will do a first pass that probably works 90%! The first thing to do is open the new editor page, set the MIDI in/out, and move a slider or two. Then, run the __Hardware Self-Test__.

![](./images/selfTestMenu.jpg)

This generates a complete report of its responses to parameter changes and fetches and stores. Errors are usually the result of typos in the synth manual, and sometimes firmware bugs that you may be the first to uncover.

![](./images/selfTestRpt.jpg)

Click **Copy Report** and paste it back to your ai, iterate if needed. The main things that come up include:

- Ambiguities in the documentation
- Timing constraints and throttles

After that you can, _optionally_, debate with it about screen layout and custom UI elements and all that fun stuff! 

This framework best fits synths with a fixed set of voice parameters, which covers a lot of older and revival synths. Variable-sized parameters _can_ be somewhat accommodated as a parameter blob and custom UI... Sprawling flagships with sample libraries, wave-sequence heaps, or software-defined voices are out of scope; those are (usually) the ones vendors still support themselves.
---

*Built with AI assistance from scanned MIDI implementation manuals and verified on real hardware — David Van Brink, 2026.*
