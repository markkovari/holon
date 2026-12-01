// Open-Meteo weather & daylight plugin implementing the home:plugin@0.1.0 contract (no API key required).

export function createWeatherPlugin({ lat = 47.4979, lng = 19.0402, city = "Budapest" } = {}) {
  let latest = { temp: null, humidity: null, isDay: null };

  return {
    manifest() {
      return {
        id: "weather-openmeteo",
        name: `Weather (${city})`,
        version: "0.1.0",
        domains: ["sensor", "binary-sensor"],
        configSchemaJson: "{}",
      };
    },
    discover() {
      return [
        {
          entityId: "sensor.outdoor_temperature",
          domain: "sensor",
          name: `${city} Temperature`,
          area: "Outdoors",
          unitOfMeasurement: "°C",
          supportedFeatures: [],
        },
        {
          entityId: "sensor.outdoor_humidity",
          domain: "sensor",
          name: `${city} Humidity`,
          area: "Outdoors",
          unitOfMeasurement: "%",
          supportedFeatures: [],
        },
        {
          entityId: "binary_sensor.daylight",
          domain: "binary-sensor",
          name: "Daylight",
          area: "Outdoors",
          supportedFeatures: [],
        },
      ];
    },
    async poll() {
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,is_day`;
        const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
        if (res.ok) {
          const json = await res.json();
          const cur = json?.current;
          if (cur) {
            latest = {
              temp: typeof cur.temperature_2m === "number" ? cur.temperature_2m : latest.temp,
              humidity: typeof cur.relative_humidity_2m === "number" ? cur.relative_humidity_2m : latest.humidity,
              isDay: typeof cur.is_day === "number" ? cur.is_day === 1 : latest.isDay,
            };
          }
        }
      } catch {
        // keep last known values if offline
      }
      const now = Date.now();
      return [
        {
          entityId: "sensor.outdoor_temperature",
          state: latest.temp !== null ? { tag: "numeric", val: latest.temp } : { tag: "unavailable" },
          attributes: [],
          updatedAtMs: now,
        },
        {
          entityId: "sensor.outdoor_humidity",
          state: latest.humidity !== null ? { tag: "numeric", val: latest.humidity } : { tag: "unavailable" },
          attributes: [],
          updatedAtMs: now,
        },
        {
          entityId: "binary_sensor.daylight",
          state: latest.isDay !== null ? { tag: "on-off", val: latest.isDay } : { tag: "unavailable" },
          attributes: [],
          updatedAtMs: now,
        },
      ];
    },
  };
}
