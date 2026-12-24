# Topside

ARC Raiders is about leaving an underground city for the surface, so every page is a sky, a horizon and the ground below it. The horizon is the one bold element. Keep everything around it quiet.

## Color

| Token                | Day                                     | Night     | Role                            |
| -------------------- | --------------------------------------- | --------- | ------------------------------- |
| `background`         | Haze `#E4DFE7`                          | `#3A2A47` | The sky. Follows the theme.     |
| `foreground`         | Plum `#1B1020`                          | `#EFE8F0` | Text and primary actions on sky |
| `ground`             | `#1B1020`                               | `#130A18` | Below the horizon. Always dark. |
| `ground-foreground`  | light                                   | same      | Text and primary actions there  |
| `signal`             | Amber `#F6B23C`                         | same      | The dial's pointer and its stop |
| `danger`             | `#A32F3A`                               | lighter   | Leaving a channel, errors       |
| `dusk-1` to `dusk-4` | `#F6B23C` `#DD7A34` `#97403F` `#512540` | same      | The light over the horizon      |

`src/styles.css` has the exact values. The dusk bands run from amber at the sky to plum at the ground. They are one light, not a legend: never give a command or group its own color or symbol. Its name says what it is.

Put `on-ground` on a dark section so its focus rings stay visible.

## Type

Archivo, one variable family. The `sign` and `sign-sm` utilities use its width axis for headings and dial labels. Everything read as a sentence stays at normal width.

## The horizon

`view/horizon.ts` draws it and `src/styles.css` places everything from its radius, `--r`. The bands always add up to `--rim` of that radius.

- On the home page it is a dial. Its stops are a kit RadioGroup and `landing/turnDial.ts` adds dragging. The chat sits under it: a stop plays its command there with a saved answer.
- On the connection page the bands are the status: lit when chat is ready, faded when it is not, pulsing while a request runs.
- On the 404 page they are faded.

## The chat

`landing/chatPanel.ts` mimics a stream chat with saved answers, one per command. It plays each command once, turning the dial as it goes, and waits while it is off screen, hovered or focused. Picking a command stops it for good, and it never plays under reduced motion. There is nothing to type into. The panel keeps its height so a message never moves the page.

## Motion

Motion answers an action or reports a state. The bands rising on load and the example chat playing through are the exceptions. Interface transitions stay under 300ms, exits are faster than entrances, and `ease-out` and `ease-in-out` are the custom curves in `src/styles.css`. The dial takes 520ms because it travels far. Reduced motion turns all of it off.
