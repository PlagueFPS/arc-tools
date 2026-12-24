# Topside

ARC Raiders is about leaving an underground city for the surface, so every page is a sky, a horizon and the ground below it. The horizon is the one bold element. Keep everything around it quiet.

## Color

Every color comes from the logo: the robot's visor, its eyes and the two swooshes around it.

| Token                | Day                                     | Night     | Role                               |
| -------------------- | --------------------------------------- | --------- | ---------------------------------- |
| `background`         | `#E3ECF7`                               | `#12294A` | The sky. Follows the theme.        |
| `foreground`         | Visor `#061321`                         | `#EEF4FB` | Text and primary actions on sky    |
| `ground`             | `#061321`                               | `#040C17` | Below the horizon. Always dark.    |
| `ground-foreground`  | `#EEF4FB`                               | same      | Text and primary actions there     |
| `signal`             | Eye cyan `#00DCFF`                      | same      | The dial's pointer, the bot's name |
| `danger`             | `#C8102E`                               | same      | Leaving a channel, errors          |
| `dusk-1` to `dusk-4` | `#FFC800` `#FF8A00` `#FF4D1C` `#F0142F` | same      | The light over the horizon         |

`src/styles.css` has the exact values, and `theme/theme.ts` repeats the sky and text colors for the first paint. The dusk bands are the logo's warm swoosh, from yellow at the sky to red at the ground. They are one light, not a legend: never give a command or group its own color or symbol. Its name says what it is. Cyan belongs to the bot and only sits on the ground, because it is too light to read on the day sky.

Put `on-ground` on a dark section so its focus rings stay visible.

## Logo

`view/brand.ts` shows the full logo in the header and only the robot below 560px. The files in `src/assets/` are WebP copies at the sizes shown, made with `img optimize`. The browser tab uses `public/favicon.png`, because not every browser accepts a WebP icon. The artwork carries its own dark outline, so it needs no plate behind it on either theme.

## Type

Archivo, one variable family. The `sign` and `sign-sm` utilities use its width axis for headings and dial labels. Everything read as a sentence stays at normal width.

## The horizon

`view/horizon.ts` draws it and `src/styles.css` places everything from its radius, `--r`. The bands always add up to `--rim` of that radius.

- On the home page it is a dial. Its stops are a kit RadioGroup and `landing/turnDial.ts` adds dragging. The chat sits under it: a stop plays its command there with a saved answer.
- On the connection page the bands are the status: lit when chat is ready, faded when it is not, pulsing while a request runs.
- On the owner page they show whether the bot itself can chat, in the same three states.
- On the 404 page they are faded.

## The chat

`landing/chatPanel.ts` mimics a stream chat with saved answers, one per command. It plays each command once, turning the dial as it goes, and waits while it is off screen, hovered or focused. Picking a command stops it for good, and it never plays under reduced motion. There is nothing to type into. The panel keeps its height so a message never moves the page.

## Motion

Motion answers an action or reports a state. The bands rising on load and the example chat playing through are the exceptions. Interface transitions stay under 300ms, exits are faster than entrances, and `ease-out` and `ease-in-out` are the custom curves in `src/styles.css`. The dial takes 520ms because it travels far. Reduced motion turns all of it off.
