// TODO: Define a City class with name and id properties

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { v4 as uuidv4 } from "uuid";

// server/db/db.json, found from this file rather than the working directory.
// HISTORY_FILE lets tests point at a temp file.
const defaultHistoryFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../db/db.json"
);
const historyFile = () => process.env.HISTORY_FILE || defaultHistoryFile;

class City {
  name: string;
  id: string;

  constructor(name: string, id: string) {
    this.name = name;
    this.id = id;
  }
}

// TODO: Complete the HistoryService class
class HistoryService {
  // TODO: Define a read method that reads from the searchHistory.json file

   private async read() {
    return await fs.readFile(historyFile(), {
      flag: 'a+',
      encoding: 'utf8',
    });
   }

  // TODO: Define a write method that writes the updated cities array to the searchHistory.json file

   private async write(cities: City[]) {
    return await fs.writeFile(historyFile(), JSON.stringify(cities, null, '\t'));
   }

  // TODO: Define a getCities method that reads the cities from the searchHistory.json file and returns them as an array of City objects

  async getCities() {
    return await this.read().then((cities) => {
      let parsedCities: City[];

      // If cities isn't an array or can't be turned into one, send back a new empty array
      try {
        parsedCities = [].concat(JSON.parse(cities));
      } catch (err) {
        parsedCities = [];
      }

      return parsedCities;
    });
  }

  // TODO Define an addCity method that adds a city to the searchHistory.json file

  async addCity(city: string) {
    if (!city) {
      throw new Error('city cannot be blank');
    }

    // The list is oldest first (the client shows it newest first). A repeat
    // search, in any letter case, moves the existing entry to the end
    // instead of adding a duplicate.
    const cities = await this.getCities();
    const key = city.toLowerCase();
    const existing = cities.find((entry) => entry.name.toLowerCase() === key);
    const entry: City = existing ?? { name: city, id: uuidv4() };
    await this.write([
      ...cities.filter((other) => other !== existing),
      entry,
    ]);
    return entry;
  }

  // * BONUS TODO: Define a removeCity method that removes a city from the searchHistory.json file
  async removeCity(id: string) {
    return await this.getCities()
      .then((cities) => cities.filter((city) => city.id !== id))
      .then((filteredCities) => this.write(filteredCities));
  }
}

export default new HistoryService();
