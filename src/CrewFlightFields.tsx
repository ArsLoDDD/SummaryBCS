import type { CrewFlightData } from "./flightPlan";
import { createFlightAircraft, FLIGHT_TASKS } from "./flightPlan";
import { Plus, Trash2 } from "lucide-react";
import { formatFlightWeather } from "./flightWeather";
import CustomSelect, { type CustomSelectOption } from "./CustomSelect";
import { FlightPointList } from "./FlightPointList";
import { FlightWeatherFields } from "./FlightWeatherFields";

interface Props {
  value: CrewFlightData;
  onChange: (value: CrewFlightData) => void;
  sectorValue: string;
  sectorOptions: ReadonlyArray<CustomSelectOption>;
  onSectorChange: (value: string) => void;
  aircraftName?: string;
}

/** One crew editor; the plan's inline weather editor uses the same weather fields. */
export function CrewFlightFields({ value, onChange, sectorValue, sectorOptions, onSectorChange, aircraftName = "" }: Props) {
  const patch = <K extends keyof CrewFlightData>(field: K, next: CrewFlightData[K]) => onChange({ ...value, [field]: next });
  const sectors = sectorOptions.filter((option) => option.value !== "");
  if (sectorValue && !sectors.some((option) => option.value === sectorValue)) sectors.unshift({ value: sectorValue, label: sectorValue });
  const legacyWeather = value.weather.trim() && !Object.values(value.weatherValues).some((item) => item.trim());
  const addAircraft = () => {
    const legacy = aircraftName.trim() || value.boardNumber.trim()
      ? [createFlightAircraft(aircraftName, value.boardNumber.trim() ? [value.boardNumber] : [])] : [];
    patch("aircraft", [...(value.aircraft ?? legacy), createFlightAircraft()]);
  };
  return <fieldset className="crew-flight-fields"><legend>План польотів</legend>
    <label className="crew-flight-inclusion"><input type="checkbox" checked={value.included} onChange={(event) => patch("included", event.target.checked)} />Включити екіпаж у план польотів</label>

    <section className="crew-flight-section" aria-label="Основні параметри польоту"><h4>Основне</h4>
      <div className="bcs-data-form-grid">
        <label className="bcs-data-field bcs-data-wide"><span>Смуга відповідальності / сектор роботи</span>
          <CustomSelect portal ariaLabel="Смуга відповідальності / сектор роботи" value={sectorValue}
            options={[{ value: "", label: "Не обрано" }, ...sectors]} onChange={onSectorChange} />
        </label>
        <p className="bcs-data-form-note bcs-data-wide">Спільне значення з БЧС: зміна сектора оновить пов’язані дані позиції.</p>
        <label className="bcs-data-field bcs-data-wide"><span>Завдання польоту</span>
          <CustomSelect portal ariaLabel="Завдання польоту" value={value.task}
            options={[{ value: "", label: "Не обрано" }, ...Array.from(new Set([...FLIGHT_TASKS, ...(value.task ? [value.task] : [])])).map((task) => ({ value: task, label: task }))]}
            onChange={(task) => patch("task", task)} />
        </label>
        <label className="bcs-data-field"><span>Початок роботи</span><input type="time" value={value.startTime} onChange={(event) => patch("startTime", event.target.value)} /></label>
        <label className="bcs-data-field"><span>Закінчення роботи</span><input type="time" value={value.endTime} onChange={(event) => patch("endTime", event.target.value)} /></label>
      </div>
    </section>

    <section className="crew-flight-section" aria-label="БпЛА для плану"><h4>БпЛА</h4>
      {value.aircraft === undefined ? <>
        {aircraftName.trim() && <p className="bcs-data-form-note">БпАК: {aircraftName}</p>}
        <label className="bcs-data-field"><span>Номер борта / серійний номер</span><input value={value.boardNumber} onChange={(event) => patch("boardNumber", event.target.value)} /></label>
      </> : <div className="flight-aircraft-list">
        {value.aircraft.map((aircraft, index) => <section className="flight-aircraft-item" key={aircraft.id} aria-label={`БпАК ${index + 1}`}>
          <div className="flight-aircraft-heading"><h5>БпАК {index + 1}</h5>
            <button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={`Прибрати БпАК ${index + 1} із плану`} title="Прибрати БпАК із плану"
              onClick={() => patch("aircraft", value.aircraft!.filter((item) => item.id !== aircraft.id))}><Trash2 size={16} /></button>
          </div>
          <label className="bcs-data-field"><span>Назва БпАК</span><input aria-label={`Назва БпАК ${index + 1}`} value={aircraft.name}
            onChange={(event) => patch("aircraft", value.aircraft!.map((item) => item.id === aircraft.id ? { ...item, name: event.target.value } : item))} /></label>
          <FlightPointList label={`Серійні номери БпАК ${index + 1}`} inputPlaceholder="Серійний номер" itemLabel="номер" value={aircraft.serialNumbers}
            onChange={(serialNumbers) => patch("aircraft", value.aircraft!.map((item) => item.id === aircraft.id ? { ...item, serialNumbers } : item))} />
        </section>)}
        {!value.aircraft.length && <p className="bcs-data-form-note">БпАК для плану не додано.</p>}
      </div>}
      <div className="flight-aircraft-actions">
        <button type="button" className="bcs-data-button" aria-label="Додати ще БпАК" onClick={addAircraft}><Plus size={16} />Додати ще БпАК</button>
        {value.aircraft !== undefined && <button type="button" className="bcs-data-button" aria-label="Повернути один БпАК" onClick={() => patch("aircraft", undefined)}>Повернути один БпАК</button>}
      </div>
      <p className="bcs-data-form-note">Додаткові БпАК і серійні номери — за потреби. Позначки «(день)» або «(ніч)» можна вписати в назві. Дані БЧС від цього не змінюються.</p>
      <div className="bcs-data-form-grid">
        <label className="bcs-data-field"><span>Кількість БпЛА — день</span><input type="number" min="0" step="1" value={value.dayUavCount} onChange={(event) => patch("dayUavCount", event.target.value)} /></label>
        <label className="bcs-data-field"><span>Кількість БпЛА — ніч</span><input type="number" min="0" step="1" value={value.nightUavCount} onChange={(event) => patch("nightUavCount", event.target.value)} /></label>
      </div>
      <p className="bcs-data-form-note">Нульова кількість не додає окремого рядка до плану.</p>
    </section>

    <section className="crew-flight-section" aria-label="Маршрут і район виконання"><h4>Маршрут і район</h4>
      <div className="bcs-data-form-grid">
        <FlightPointList label="Маршрут" value={value.routePoints} onChange={(routePoints) => onChange({ ...value, routePoints, route: routePoints.map((point) => point.trim()).filter(Boolean).join(", ") })} />
        <FlightPointList label="Район виконання завдання" value={value.areaPoints} onChange={(areaPoints) => onChange({ ...value, areaPoints, area: areaPoints.map((point) => point.trim()).filter(Boolean).join(", ") })} />
        <label className="bcs-data-field"><span>Висота від, м</span><input type="number" min="0" step="any" value={value.altitudeFrom} onChange={(event) => patch("altitudeFrom", event.target.value)} /></label>
        <label className="bcs-data-field"><span>Висота до, м</span><input type="number" min="0" step="any" value={value.altitudeTo} onChange={(event) => patch("altitudeTo", event.target.value)} /></label>
      </div>
    </section>

    <section className="crew-flight-section" aria-label="Забезпечення польоту"><h4>Забезпечення</h4>
      <div className="bcs-data-form-grid">
        <label className="bcs-data-field"><span>Автомобіль — марка / модель</span><input value={value.vehicleModel} onChange={(event) => patch("vehicleModel", event.target.value)} /></label>
        <label className="bcs-data-field"><span>Номерний знак автомобіля</span><input value={value.vehiclePlate} onChange={(event) => patch("vehiclePlate", event.target.value)} /></label>
      </div>
    </section>

    <section className="crew-flight-section" aria-label="Погодні умови польоту"><h4>Погода</h4>
      {legacyWeather && <p className="flight-weather-legacy">Попередній запис: {value.weather}. Він зберігається, доки ви не введете нові значення.</p>}
      <FlightWeatherFields value={value.weatherValues} onChange={(weatherValues) => onChange({ ...value, weatherValues, weather: formatFlightWeather(weatherValues) })} />
    </section>
  </fieldset>;
}
