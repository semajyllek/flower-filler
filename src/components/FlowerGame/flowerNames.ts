// Oxford-102 class names, indexed by the manifest's `cls` (1-based Oxford label).
// Two Oxford labels name the wrong plant; the photos show nasturtiums (89) and pink quill (93).
const NAMES = [
  'Pink Primrose', 'Hard-leaved Pocket Orchid', 'Canterbury Bells', 'Sweet Pea', 'English Marigold',
  'Tiger Lily', 'Moon Orchid', 'Bird of Paradise', 'Monkshood', 'Globe Thistle',
  'Snapdragon', "Colt's Foot", 'King Protea', 'Spear Thistle', 'Yellow Iris',
  'Globe-flower', 'Purple Coneflower', 'Peruvian Lily', 'Balloon Flower', 'Giant White Arum Lily',
  'Fire Lily', 'Pincushion Flower', 'Fritillary', 'Red Ginger', 'Grape Hyacinth',
  'Corn Poppy', 'Prince of Wales Feathers', 'Stemless Gentian', 'Artichoke', 'Sweet William',
  'Carnation', 'Garden Phlox', 'Love-in-a-mist', 'Cosmos', 'Alpine Sea Holly',
  'Ruby-lipped Cattleya', 'Cape Flower', 'Great Masterwort', 'Siam Tulip', 'Lenten Rose',
  'Barberton Daisy', 'Daffodil', 'Sword Lily', 'Poinsettia', 'Bolero Deep Blue',
  'Wallflower', 'Marigold', 'Buttercup', 'Oxeye Daisy', 'Common Dandelion',
  'Petunia', 'Wild Pansy', 'Primula', 'Sunflower', 'Pelargonium',
  'Bishop of Llandaff', 'Gaura', 'Geranium', 'Orange Dahlia', 'Pink-yellow Dahlia',
  'Cautleya', 'Japanese Anemone', 'Black-eyed Susan', 'Silverbush', 'California Poppy',
  'Osteospermum', 'Spring Crocus', 'Bearded Iris', 'Windflower', 'Tree Poppy',
  'Gazania', 'Azalea', 'Water Lily', 'Rose', 'Thorn Apple',
  'Morning Glory', 'Passion Flower', 'Lotus', 'Toad Lily', 'Anthurium',
  'Frangipani', 'Clematis', 'Hibiscus', 'Columbine', 'Desert Rose',
  'Tree Mallow', 'Magnolia', 'Cyclamen', 'Nasturtium', 'Canna Lily',
  'Hippeastrum', 'Bee Balm', 'Pink Quill', 'Foxglove', 'Bougainvillea',
  'Camellia', 'Mallow', 'Mexican Petunia', 'Bromeliad', 'Blanket Flower',
  'Trumpet Creeper', 'Blackberry Lily',
];

export const flowerName = (cls?: number): string | undefined =>
  cls && cls >= 1 && cls <= NAMES.length ? NAMES[cls - 1] : undefined;
