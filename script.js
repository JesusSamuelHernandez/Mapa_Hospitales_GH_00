import CONFIG from './config.js';

// CONFIGURACIÓN INICIAL
mapboxgl.accessToken = CONFIG.MAPBOX_TOKEN;

let modoOscuro = localStorage.getItem('modoOscuro') === 'true';

const map = new mapboxgl.Map({
    container: 'map',
    style: modoOscuro ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/light-v11',
    center: [-99.1332, 19.4326],
    zoom: 4.5,
    pitch: 45,
    bearing: -10
});

map.addControl(new mapboxgl.NavigationControl());

// VARIABLES GLOBALES
let datosHospitales = {};
let datosMedicamentos = {};
let datosExistencias = [];
let datosEstadosGeo = null;
let hoveredEstadoId = null;
let datosListos = false;
let listenersCapasConfigurados = false;

// Routing
let modoRuta = false;
let origenRuta = null;    // { clues, nombre, coords: [lon, lat] }
let destinoRuta = null;
let marcadorOrigen = null;
let marcadorDestino = null;
let rutaDebounceTimer = null;
let contadorPeticionesRuta = 0;
const MAX_PETICIONES_RUTA = 50;

// ─── CARGA INICIAL DE DATOS ───────────────────────────────────────────────────

map.on('load', async () => {
    try {
        console.log("Iniciando carga de datos...");

        const [resHosp, resMed, resExis, resEdo] = await Promise.all([
            fetch('./data/hospitales.json'),
            fetch('./data/medicamentos.json'),
            fetch('./data/existencias.json'),
            fetch('./data/ESTADOS_IMSB.json')
        ]);

        datosHospitales = await resHosp.json();
        datosMedicamentos = await resMed.json();
        datosExistencias = await resExis.json();
        datosEstadosGeo = await resEdo.json();

        // 1. Llenar el selector de medicamentos
        const selectorMed = document.getElementById('selector-medicamento');
        const clavesOrdenadas = Object.keys(datosMedicamentos).sort((a, b) =>
            datosMedicamentos[a].localeCompare(datosMedicamentos[b])
        );

        const todasLasOpciones = clavesOrdenadas.map(clave => ({
            value: clave,
            desc: datosMedicamentos[clave],
            searchStr: `${datosMedicamentos[clave]} ${clave}`.toLowerCase()
        }));

        clavesOrdenadas.forEach(clave => {
            const opt = document.createElement('option');
            opt.value = clave;
            selectorMed.appendChild(opt);
        });

        const inputBusqueda   = document.getElementById('busqueda-med');
        const listaMed        = document.getElementById('lista-med');
        const medSeleccionado = document.getElementById('med-seleccionado');
        const medTexto        = document.getElementById('med-seleccionado-texto');
        const btnLimpiar      = document.getElementById('btn-limpiar-med');

        function mostrarSugerencias(termino) {
            const t = termino.toLowerCase().trim();
            if (!t) { listaMed.style.display = 'none'; return; }
            const coincidencias = todasLasOpciones.filter(op => op.searchStr.includes(t)).slice(0, 10);
            if (!coincidencias.length) { listaMed.style.display = 'none'; return; }
            listaMed.innerHTML = '';
            coincidencias.forEach(op => {
                const item = document.createElement('div');
                item.className = 'sugerencia-item';
                item.innerHTML = `<span class="clave-tag">${op.value}</span>${op.desc}`;
                item.addEventListener('mousedown', () => seleccionarMed(op));
                listaMed.appendChild(item);
            });
            listaMed.style.display = 'block';
        }

        function seleccionarMed(op) {
            selectorMed.value = op.value;
            inputBusqueda.value = '';
            listaMed.style.display = 'none';
            medTexto.textContent = `${op.value} — ${op.desc}`;
            medSeleccionado.style.display = 'flex';
            actualizarSelectorEstados(op.value);
            aplicarFiltros();
        }

        function limpiarMed() {
            selectorMed.value = '';
            inputBusqueda.value = '';
            listaMed.style.display = 'none';
            medSeleccionado.style.display = 'none';
            actualizarSelectorEstados('');
            aplicarFiltros();
        }

        inputBusqueda.addEventListener('input', (e) => mostrarSugerencias(e.target.value));
        inputBusqueda.addEventListener('blur', () => setTimeout(() => { listaMed.style.display = 'none'; }, 150));
        inputBusqueda.addEventListener('focus', (e) => { if (e.target.value) mostrarSugerencias(e.target.value); });
        btnLimpiar.addEventListener('click', limpiarMed);

        document.getElementById('btn-restablecer').addEventListener('click', () => {
            selectorMed.value = '';
            inputBusqueda.value = '';
            listaMed.style.display = 'none';
            medSeleccionado.style.display = 'none';
            actualizarSelectorEstados('');
            document.getElementById('selector-estado').value = '';
            aplicarFiltros();
            map.flyTo({ center: [-99.1332, 19.4326], zoom: 4.5, pitch: 0, bearing: 0, duration: 1000 });
        });

        document.getElementById('btn-modo').addEventListener('click', toggleModo);
        document.getElementById('btn-ruta').addEventListener('click', toggleModoRuta);
        document.getElementById('btn-limpiar-ruta').addEventListener('click', () => limpiarRuta(true));
        document.getElementById('selector-estado').addEventListener('change', () => {
            aplicarFiltros();
            actualizarBtnTodosEstados();
        });
        document.getElementById('selector-medicamento').addEventListener('change', aplicarFiltros);

        document.getElementById('btn-todos-estados').addEventListener('click', () => {
            document.getElementById('selector-estado').value = '';
            aplicarFiltros();
            actualizarBtnTodosEstados();
            map.flyTo({ center: [-99.1332, 19.4326], zoom: 4.5, pitch: 0, bearing: 0, duration: 1000 });
        });

        // 2. Llenar el selector de estados
        actualizarSelectorEstados('');

        // 3. Marcar datos listos e inicializar capas
        datosListos = true;
        inicializarCapas();
        actualizarContador(-1);
        actualizarBtnModo();

        console.log("Sistema listo.");

    } catch (error) {
        console.error("Error cargando los archivos JSON. Revisa la carpeta /data", error);
    }
});

// Re-inicializar capas cada vez que cambia el estilo (incluyendo toggle modo)
map.on('style.load', () => {
    if (datosListos) {
        hoveredEstadoId = null;
        // Limpiar marcadores de ruta (el source se re-crea en inicializarCapas)
        origenRuta = null;
        destinoRuta = null;
        if (marcadorOrigen) { marcadorOrigen.remove(); marcadorOrigen = null; }
        if (marcadorDestino) { marcadorDestino.remove(); marcadorDestino = null; }
        const infoEl = document.getElementById('ruta-info');
        if (infoEl) infoEl.style.display = 'none';
        if (modoRuta) actualizarPanelRuta();
        inicializarCapas();
    }
});

// ─── INICIALIZACIÓN DE CAPAS (se ejecuta en cada cambio de estilo) ────────────

function inicializarCapas() {
    // --- TERRENO 3D ---
    map.addSource('mapbox-dem', {
        'type': 'raster-dem',
        'url': 'mapbox://mapbox.mapbox-terrain-dem-v1',
        'tileSize': 512,
        'maxzoom': 14
    });
    map.setTerrain({ 'source': 'mapbox-dem', 'exaggeration': 3 });

    map.addLayer({
        'id': 'hillshade',
        'type': 'hillshade',
        'source': 'mapbox-dem',
        'paint': {
            'hillshade-exaggeration': 0.5,
            'hillshade-shadow-color': modoOscuro ? '#000000' : '#473B24',
            'hillshade-highlight-color': modoOscuro ? '#555555' : '#ffffff',
            'hillshade-illumination-direction': 335
        }
    });

    map.addLayer({
        'id': 'sky',
        'type': 'sky',
        'paint': {
            'sky-type': 'atmosphere',
            'sky-atmosphere-sun': [0.0, 0.0],
            'sky-atmosphere-sun-intensity': 15
        }
    });

    // --- CAPA DE ESTADOS ---
    map.addSource('estados-src', {
        type: 'geojson',
        data: datosEstadosGeo,
        promoteId: 'fid'
    });

    const colorLinea = modoOscuro ? '#aaaaaa' : '#6366f1';

    map.addLayer({
        id: 'estados-fill',
        type: 'fill',
        source: 'estados-src',
        paint: {
            'fill-color': colorLinea,
            'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.15, 0]
        }
    });

    map.addLayer({
        id: 'estados-line',
        type: 'line',
        source: 'estados-src',
        paint: {
            'line-color': colorLinea,
            'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 2.5, 0.8],
            'line-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.9, 0.25]
        }
    });

    // --- CAPA DE RUTA ---
    map.addSource('ruta-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
    });
    map.addLayer({
        id: 'ruta-layer',
        type: 'line',
        source: 'ruta-src',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#00d4ff', 'line-width': 6, 'line-opacity': 0.9 }
    });

    // --- CAPA DE HOSPITALES ---
    map.addSource('hospitales-src', {
        'type': 'geojson',
        'data': { 'type': 'FeatureCollection', 'features': [] }
    });

    // Expresión de color reutilizada en las tres capas concéntricas
    const colorSemaforo = [
        'case',
        ['has', 'cobertura'],
        [
            'case',
            ['<', ['get', 'cobertura'], 0],
            '#4a5568',   // gris: sin demanda
            ['step', ['get', 'cobertura'],
                '#e53e3e',         // rojo:     < 0.50
                0.50, '#ecc94b',   // amarillo: 0.50–0.74
                0.75, '#38a169'    // verde:    >= 0.75
            ]
        ],
        '#007cbf'  // azul: sin medicamento seleccionado
    ];

    // Halo exterior — 30% opacidad
    map.addLayer({
        'id': 'hospitales-halo',
        'type': 'circle',
        'source': 'hospitales-src',
        'paint': {
            'circle-radius': ['case', ['has', 'cobertura'], 26, 16],
            'circle-color': colorSemaforo,
            'circle-opacity': 0.3,
            'circle-stroke-width': 0
        }
    });

    // Anillo medio — 60% opacidad
    map.addLayer({
        'id': 'hospitales-medio',
        'type': 'circle',
        'source': 'hospitales-src',
        'paint': {
            'circle-radius': ['case', ['has', 'cobertura'], 18, 11],
            'circle-color': colorSemaforo,
            'circle-opacity': 0.6,
            'circle-stroke-width': 0
        }
    });

    // Núcleo central — 90% opacidad (sobre este se lee el texto)
    map.addLayer({
        'id': 'hospitales-layer',
        'type': 'circle',
        'source': 'hospitales-src',
        'paint': {
            'circle-radius': ['case', ['has', 'cobertura'], 11, 7],
            'circle-color': colorSemaforo,
            'circle-opacity': 0.9,
            'circle-stroke-width': 0
        }
    });

    // Texto de existencias centrado sobre el núcleo
    map.addLayer({
        'id': 'hospitales-labels',
        'type': 'symbol',
        'source': 'hospitales-src',
        'filter': ['has', 'stockActual'],
        'layout': {
            'text-field': ['to-string', ['get', 'stockActual']],
            'text-font': ['DIN Offc Pro Bold', 'Arial Unicode MS Bold'],
            'text-size': 11,
            'text-allow-overlap': true,
            'text-ignore-placement': true
        },
        'paint': {
            'text-color': [
                'case',
                ['all', ['>=', ['get', 'cobertura'], 0.50], ['<', ['get', 'cobertura'], 0.75]],
                '#1a202c',   // texto oscuro sobre amarillo
                '#ffffff'    // texto blanco sobre el resto
            ],
            'text-halo-width': 0
        }
    });

    // Event listeners de hover y popup — solo se registran una vez (un pequeño cambio)
    if (!listenersCapasConfigurados) {
        map.on('mousemove', 'estados-fill', (e) => {
            map.getCanvas().style.cursor = 'pointer';
            if (e.features.length > 0) {
                if (hoveredEstadoId !== null) {
                    map.setFeatureState({ source: 'estados-src', id: hoveredEstadoId }, { hover: false });
                }
                hoveredEstadoId = e.features[0].id;
                map.setFeatureState({ source: 'estados-src', id: hoveredEstadoId }, { hover: true });
            }
        });

        map.on('mouseleave', 'estados-fill', () => {
            map.getCanvas().style.cursor = '';
            if (hoveredEstadoId !== null) {
                map.setFeatureState({ source: 'estados-src', id: hoveredEstadoId }, { hover: false });
                hoveredEstadoId = null;
            }
        });

        map.on('click', 'estados-fill', (e) => {
            if (!e.features.length) return;
            // No seleccionar estado si hay un hospital en el mismo punto
            const hospitalesEnPunto = map.queryRenderedFeatures(e.point, { layers: ['hospitales-layer'] });
            if (hospitalesEnPunto.length > 0) return;
            const nomgeo = e.features[0].properties.NOMGEO;
            const selectorEdo = document.getElementById('selector-estado');
            const normNomgeo = normalizarEstado(nomgeo);
            const opcion = Array.from(selectorEdo.options).find(opt =>
                normalizarEstado(opt.value) === normNomgeo
            );
            if (opcion) {
                selectorEdo.value = opcion.value;
                aplicarFiltros();
                actualizarBtnTodosEstados();
            }
        });

        map.on('click', 'hospitales-layer', (e) => {
            if (!modoRuta || !e.features.length) return;
            const prop = e.features[0].properties;
            const coords = e.features[0].geometry.coordinates.slice();
            seleccionarHospitalRuta({ clues: prop.clues, nombre: prop.nombre, coords });
        });

        configurarPopups();
        listenersCapasConfigurados = true;
    }

    // Restaurar los puntos visibles con los filtros activos
    aplicarFiltros();
}

// ─── MODO OSCURO / CLARO ──────────────────────────────────────────────────────

function toggleModo() {
    modoOscuro = !modoOscuro;
    localStorage.setItem('modoOscuro', modoOscuro);
    map.setStyle(modoOscuro ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/light-v11');
    actualizarBtnModo();
}

function actualizarBtnTodosEstados() {
    const btn = document.getElementById('btn-todos-estados');
    if (!btn) return;
    const valor = document.getElementById('selector-estado').value;
    btn.style.display = valor ? 'block' : 'none';
}

function actualizarBtnModo() {
    const btn = document.getElementById('btn-modo');
    if (!btn) return;
    btn.textContent = modoOscuro ? '☀️' : '🌙';
    btn.title = modoOscuro ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
}

// Aplicar preferencia guardada al ícono al cargar la página
actualizarBtnModo();

// ─── FUNCIONES DE APOYO ───────────────────────────────────────────────────────

function generarFeatures(nodos) {
    return Object.keys(nodos).map(clues => ({
        'type': 'Feature',
        'geometry': { 'type': 'Point', 'coordinates': [nodos[clues].lon, nodos[clues].lat] },
        'properties': {
            'clues': clues,
            'nombre': nodos[clues].hospital,
            'estado': nodos[clues].estado
        }
    }));
}

function aplicarFiltros() {
    const claveMed = document.getElementById('selector-medicamento').value;
    const nombreEdo = document.getElementById('selector-estado').value;

    if (!claveMed && !nombreEdo) {
        map.getSource('hospitales-src').setData({ 'type': 'FeatureCollection', 'features': [] });
        document.getElementById('leyenda-semaforo').style.display = 'none';
        actualizarContador(-1);
        actualizarBtnTodosEstados();
        return;
    }

    let resultantes = generarFeatures(datosHospitales);

    if (claveMed) {
        const conStock = datosExistencias.filter(ex => ex.clave_cnis === claveMed);
        const mapaStock = {};
        conStock.forEach(ex => mapaStock[ex.clues] = { existencia: ex.existencia, cobertura: ex.cobertura });

        resultantes = resultantes
            .filter(f => mapaStock[f.properties.clues] !== undefined)
            .map(f => {
                f.properties.stockActual = mapaStock[f.properties.clues].existencia;
                f.properties.cobertura = mapaStock[f.properties.clues].cobertura;
                f.properties.medNombre = datosMedicamentos[claveMed];
                return f;
            });
    }

    if (nombreEdo) {
        resultantes = resultantes.filter(f => f.properties.estado === nombreEdo);
        fitBoundsEstado(nombreEdo);
    } else {
        map.flyTo({ center: [-99.1332, 19.4326], zoom: 4.5, duration: 800 });
    }

    map.getSource('hospitales-src').setData({
        'type': 'FeatureCollection',
        'features': resultantes
    });

    document.getElementById('leyenda-semaforo').style.display = claveMed ? 'block' : 'none';
    actualizarContador(resultantes.length);
    actualizarBtnTodosEstados();
}

function configurarPopups() {
    const popup = new mapboxgl.Popup({ closeButton: false, closeOnClick: false });

    map.on('mouseenter', 'hospitales-layer', (e) => {
        map.getCanvas().style.cursor = 'pointer';
        const prop = e.features[0].properties;
        const coords = e.features[0].geometry.coordinates.slice();

        let stockHtml = '';
        if (prop.stockActual !== undefined) {
            const coberturaTexto = prop.cobertura < 0
                ? 'Sin demanda'
                : `${prop.cobertura} x`;
            stockHtml = `<div style="border-top: 1px solid #e2e8f0; margin-top: 8px; padding-top: 8px;">
                            <div style="font-size: 0.8rem; color: #718096; margin-bottom: 2px;">${prop.medNombre}</div>
                            <div style="font-size: 0.9rem; color: #2d3748; margin-bottom: 2px;">
                                Existencias: <strong>${prop.stockActual}</strong>
                            </div>
                            <div style="font-size: 0.9rem; color: #2d3748;">
                                Cobertura: <strong>${coberturaTexto}</strong>
                            </div>
                         </div>`;
        }

        const html = `
            <div style="font-family: 'Segoe UI', sans-serif; padding: 10px 12px; min-width: 220px;">
                <div style="font-size: 1rem; font-weight: bold; color: #1a202c; margin-bottom: 6px; line-height: 1.3;">
                    ${prop.nombre}
                </div>
                <div style="font-size: 0.85rem; color: #718096;">CLUES: ${prop.clues}</div>
                <div style="font-size: 0.85rem; color: #718096;">Estado: ${prop.estado}</div>
                ${stockHtml}
            </div>
        `;

        popup.setLngLat(coords).setHTML(html).addTo(map);
    });

    map.on('mouseleave', 'hospitales-layer', () => {
        map.getCanvas().style.cursor = '';
        popup.remove();
    });
}

function actualizarContador(n) {
    const el = document.getElementById('contador');
    if (!el) return;
    el.innerText = n === -1 ? 'Selecciona un medicamento o estado' : `Unidades encontradas: ${n}`;
}

function actualizarSelectorEstados(claveMed) {
    const selectorEdo = document.getElementById('selector-estado');
    const seleccionActual = selectorEdo.value;

    let estadosFiltrados;
    if (claveMed) {
        const cluesConMed = new Set(
            datosExistencias.filter(ex => ex.clave_cnis === claveMed).map(ex => ex.clues)
        );
        estadosFiltrados = [...new Set(
            Object.entries(datosHospitales)
                .filter(([clues]) => cluesConMed.has(clues))
                .map(([, h]) => h.estado)
        )].sort();
    } else {
        estadosFiltrados = [...new Set(Object.values(datosHospitales).map(h => h.estado))].sort();
    }

    selectorEdo.innerHTML = '<option value="">Todos los estados</option>';
    estadosFiltrados.forEach(estado => {
        const option = document.createElement('option');
        option.value = estado;
        option.textContent = estado;
        if (estado === seleccionActual) option.selected = true;
        selectorEdo.appendChild(option);
    });

    if (seleccionActual && !estadosFiltrados.includes(seleccionActual)) {
        selectorEdo.value = '';
    }
}

function normalizarEstado(str) {
    return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
}

function fitBoundsEstado(nombreEstado) {
    if (!datosEstadosGeo) return;
    const norm = normalizarEstado(nombreEstado);
    const feature = datosEstadosGeo.features.find(f =>
        normalizarEstado(f.properties.NOMGEO) === norm
    );
    if (!feature) return;

    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    const procesarAnillo = (ring) => {
        ring.forEach(([lng, lat]) => {
            if (lng < minLng) minLng = lng;
            if (lat < minLat) minLat = lat;
            if (lng > maxLng) maxLng = lng;
            if (lat > maxLat) maxLat = lat;
        });
    };

    if (feature.geometry.type === 'MultiPolygon') {
        feature.geometry.coordinates.forEach(polygon => polygon.forEach(procesarAnillo));
    } else if (feature.geometry.type === 'Polygon') {
        feature.geometry.coordinates.forEach(procesarAnillo);
    }

    map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding: 60, pitch: 50, duration: 1000 });
}

// ─── ROUTING ──────────────────────────────────────────────────────────────────

function toggleModoRuta() {
    if (modoRuta) desactivarModoRuta();
    else activarModoRuta();
}

function activarModoRuta() {
    modoRuta = true;
    limpiarRuta(false);
    document.getElementById('panel-ruta').style.display = 'block';
    document.getElementById('btn-ruta').classList.add('activo');
    actualizarPanelRuta();
}

function desactivarModoRuta() {
    modoRuta = false;
    limpiarRuta(false);
    document.getElementById('panel-ruta').style.display = 'none';
    document.getElementById('btn-ruta').classList.remove('activo');
}

function seleccionarHospitalRuta(hospital) {
    if (!origenRuta) {
        origenRuta = hospital;
        if (marcadorOrigen) marcadorOrigen.remove();
        marcadorOrigen = new mapboxgl.Marker({ color: '#48bb78' })
            .setLngLat(hospital.coords).addTo(map);
    } else if (!destinoRuta) {
        // Validar que origen y destino sean distintos
        if (hospital.clues === origenRuta.clues) {
            document.getElementById('ruta-estado').textContent = 'El origen y el destino no pueden ser el mismo hospital.';
            return;
        }
        destinoRuta = hospital;
        if (marcadorDestino) marcadorDestino.remove();
        marcadorDestino = new mapboxgl.Marker({ color: '#fc8181' })
            .setLngLat(hospital.coords).addTo(map);
        // Debounce: esperar 500ms antes de disparar la petición
        clearTimeout(rutaDebounceTimer);
        rutaDebounceTimer = setTimeout(calcularRuta, 500);
    } else {
        // Tercer clic: reinicia selección con nuevo origen
        limpiarRuta(false);
        origenRuta = hospital;
        marcadorOrigen = new mapboxgl.Marker({ color: '#48bb78' })
            .setLngLat(hospital.coords).addTo(map);
    }
    actualizarPanelRuta();
}

async function calcularRuta() {
    if (!origenRuta || !destinoRuta) return;

    // Límite de peticiones por sesión
    if (contadorPeticionesRuta >= MAX_PETICIONES_RUTA) {
        document.getElementById('ruta-estado').textContent = `Límite de ${MAX_PETICIONES_RUTA} cálculos por sesión alcanzado. Recarga la página para continuar.`;
        return;
    }
    contadorPeticionesRuta++;

    const [lon1, lat1] = origenRuta.coords;
    const [lon2, lat2] = destinoRuta.coords;
    const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${lon1},${lat1};${lon2},${lat2}?geometries=geojson&language=es&access_token=${mapboxgl.accessToken}`;

    document.getElementById('ruta-estado').textContent = 'Calculando ruta...';

    try {
        const res  = await fetch(url);
        const data = await res.json();

        if (!data.routes || !data.routes.length) {
            document.getElementById('ruta-estado').textContent = 'No se encontró ruta entre estos puntos.';
            return;
        }

        const ruta = data.routes[0];
        const distanciaKm = (ruta.distance / 1000).toFixed(1);
        const totalMin    = Math.round(ruta.duration / 60);
        const horas       = Math.floor(totalMin / 60);
        const minutos     = totalMin % 60;
        const tiempoTexto = horas > 0 ? `${horas}h ${minutos}min` : `${minutos} min`;

        map.getSource('ruta-src').setData({ type: 'Feature', geometry: ruta.geometry });

        document.getElementById('ruta-distancia').textContent = `${distanciaKm} km`;
        document.getElementById('ruta-tiempo').textContent    = tiempoTexto;
        document.getElementById('ruta-info').style.display    = 'block';
        actualizarPanelRuta();

        // Ajustar vista para mostrar toda la ruta
        const coords  = ruta.geometry.coordinates;
        const bounds  = coords.reduce((b, c) => b.extend(c), new mapboxgl.LngLatBounds(coords[0], coords[0]));
        map.fitBounds(bounds, { padding: 80, pitch: 30, duration: 1000 });

    } catch (err) {
        console.error('Error calculando ruta:', err);
        document.getElementById('ruta-estado').textContent = 'Error al calcular la ruta.';
    }
}

function limpiarRuta(ocultarPanel = false) {
    clearTimeout(rutaDebounceTimer);
    origenRuta  = null;
    destinoRuta = null;
    if (marcadorOrigen)  { marcadorOrigen.remove();  marcadorOrigen  = null; }
    if (marcadorDestino) { marcadorDestino.remove(); marcadorDestino = null; }
    const src = map.getSource('ruta-src');
    if (src) src.setData({ type: 'FeatureCollection', features: [] });
    document.getElementById('ruta-info').style.display = 'none';
    if (ocultarPanel) {
        modoRuta = false;
        document.getElementById('panel-ruta').style.display = 'none';
        document.getElementById('btn-ruta').classList.remove('activo');
    } else if (modoRuta) {
        actualizarPanelRuta();
    }
}

function actualizarPanelRuta() {
    const el = document.getElementById('ruta-estado');
    if (!el) return;
    if (!origenRuta) {
        el.textContent = 'Haz clic en un hospital de origen.';
    } else if (!destinoRuta) {
        el.textContent = `Origen: ${origenRuta.nombre}. Ahora selecciona el destino.`;
    } else {
        el.textContent = `${origenRuta.nombre} → ${destinoRuta.nombre}`;
    }
}

//vamos a agregar un pequeño cambio para probar el deploy automático desde GitHub a Vercel, no es nada importante, solo es para verificar que el proceso funciona correctamente.
//otro pequeño cambio para verificar que el deploy automático funciona correctamente, esto no afecta en nada la funcionalidad del código, es solo para probar el proceso de deploy automático desde GitHub a Vercel.
