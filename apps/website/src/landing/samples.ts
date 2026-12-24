import type { CommandName } from "@arctools/commands/catalog";

/**
 * One example for each command. The answers are what the bot's own handlers
 * gave on December 23, 2026, with the upcoming events cut to four.
 */
export const samples: Readonly<
  Record<CommandName, { readonly subject: string; readonly answer: string }>
> = {
  find: {
    subject: "sensors",
    answer:
      "Sensors can be found in Security, Technological areas and can be dropped by Snitch, ARC Surveyor.",
  },
  loot: {
    subject: "wasp",
    answer:
      "Wasps drop the following items: Wasp Driver, ARC Alloy, ARC Powercell, Light Ammo",
  },
  sell: {
    subject: "magnetic accelerator",
    answer: "Magnetic Accelerator can be sold for 5500 coins each",
  },
  buy: {
    subject: "sensors",
    answer: "Sensors can be purchased from Celeste for 10 seeds",
  },
  craft: {
    subject: "bandage",
    answer:
      "You must have Basic Bench or Med Station 1 and the following items to craft Bandage: Fabric (x5)",
  },
  recycle: {
    subject: "battery",
    answer: "These items are granted for recycling Battery: Metal Parts (x2)",
  },
  recycleto: {
    subject: "magnetic accelerator",
    answer:
      "These items recycle to Magnetic Accelerator: Jupiter (x2), Dolabra (x2), Aphelion Rifle (x2), Equalizer (x2), Queen Reactor (x1), Matriarch Reactor (x1), Magnetron (x1)",
  },
  event: {
    subject: "night raid",
    answer: "Night Raid on Stella Montis starts in 28m",
  },
  active: {
    subject: "",
    answer:
      "Cold Snap on Buried City (ends in 28m), Ceasefire on Stella Montis (ends in 28m), ARC Frigate on Spaceport (ends in 28m), Matriarch on Dam (ends in 28m), Lush Blooms on Blue Gate (ends in 28m), Redirection on Pendola Pass (ends in 28m)",
  },
  upcoming: {
    subject: "",
    answer:
      "Bird City on Buried City (starts in 28m), Night Raid on Stella Montis (starts in 28m), Harvester on Spaceport (starts in 28m), Electromagnetic Storm on Blue Gate (starts in 28m)",
  },
};
