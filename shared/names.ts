/** Pet names for guests who join through a link, and for new things nobody has named yet: "Plucky Otter", "Mellow Heron", … */
const FIRST = `Amber Ample Balmy Bold Bouncy Brave Breezy Bright Brisk Bubbly Calm Candid Cheery Chipper Chirpy Clever Cosmic
Cosy Crisp Curious Dapper Daring Dashing Dreamy Eager Earnest Easy Epic Fabled Fancy Fearless Festive Fleet Fluffy Fond Frisky
Gallant Gentle Giddy Gleeful Golden Grand Groovy Happy Hardy Hasty Honest Humble Inky Jaunty Jazzy Jolly Jovial Keen Kind Lively
Loyal Lucky Lunar Magic Mellow Merry Mighty Mindful Misty Modest Neat Nifty Nimble Noble Peppy Perky Placid Playful Plucky Polite
Proud Quick Quiet Quirky Radiant Rapid Roaming Rosy Rustic Savvy Serene Shiny Sketchy Sleek Snappy Snug Solar Spry Steady Stellar
Sunny Swift Tidy Tranquil Trusty Upbeat Velvet Vivid Wandering Warm Whimsical Wise Witty Zany Zesty Zippy`.split(/\s+/)
const LAST = `Alpaca Axolotl Badger Beaver Bison Bobcat Capybara Caribou Cheetah Chinchilla Chipmunk Cormorant Corgi Crane Cricket
Curlew Dolphin Dormouse Dragonfly Eagle Egret Falcon Ferret Finch Firefly Flamingo Fox Gazelle Gecko Gibbon Giraffe Goldfinch
Hamster Hare Hedgehog Heron Hoopoe Hornbill Hummingbird Ibex Ibis Iguana Jackal Jaguar Jay Kestrel Kingfisher Kiwi Koala Koi
Lemur Leopard Llama Lynx Macaw Magpie Manatee Mantis Marmot Marten Meerkat Mongoose Moose Myna Narwhal Newt Ocelot Octopus Okapi
Oriole Osprey Otter Owl Panda Pangolin Parrot Pelican Penguin Pika Platypus Porcupine Puffin Quail Quokka Rabbit Raccoon Raven
Robin Salamander Sandpiper Seahorse Seal Sparrow Squirrel Starling Stork Swallow Swan Tamarin Tapir Tern Toucan Turtle Vole
Wallaby Walrus Warbler Weasel Wombat Woodpecker Wren Yak Zebra`.split(/\s+/)

const pick = (list: string[]) => list[Math.floor(Math.random() * list.length)]

/** Later attempts add a word, so a free name always turns up. */
export const petName = (attempt = 0) =>
  attempt < 4 ? `${pick(FIRST)} ${pick(LAST)}` : `${pick(FIRST)} ${pick(FIRST)} ${pick(LAST)}`

/**
 * A pet name that none of `taken` has. Pass only names the person can see: one that is skipped
 * for something out of their sight would tell them about it.
 */
export function freshName(taken: Iterable<string> = []): string {
  const there = new Set([...taken].map((t) => t.trim().toLowerCase()))
  for (let attempt = 0; ; attempt++) {
    const name = petName(attempt)
    if (!there.has(name.toLowerCase())) return name
  }
}
