export const roundCoordinate = (coord: number): number => {
  // Membulatkan ke 3 angka desimal (misal: -6.12345 -> -6.123)
  // Perbedaan 0.001 derajat sekitar ~111 meter di ekuator.
  return Math.round(coord * 1000) / 1000;
};
