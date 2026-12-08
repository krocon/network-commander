> [English](../architecture.md) · [Deutsch](../de/architecture.md) · [Français](../fr/architecture.md) · **[Español](architecture.md)** · [Polski](../pl/architecture.md) · [Русский](../ru/architecture.md)

# Arquitectura

Network Commander es un escáner LAN de escritorio: una vista principal con lista de dispositivos, panel de detalles y
barra de estado, junto con el diálogo de escaneo (interfaz, subrango) y los Ajustes.

## Capas

```
Angular (src/app)                      Rust (src-tauri/src)
  features/lan/lan.page  ─┐              commands/  (delgados, conocen Tauri)
  features/lan/lan.store ─┼─ BackendApi ─► lan.rs, settings.rs, system.rs, files.rs
  core/settings          ─┘   (invoke)       │
                    ◄── lan://state ──────── services/  (sin Tauri)
                         (listen)              lan/ (escaneo), neighbors, exec, settings_store
```

- Solo `core/backend/call.ts` llama a `invoke()` y solo `core/backend/events.ts` llama a `listen()`; todo lo demás pasa
  por `BackendApi` (pruebas: `src/testing/fake-backend-api.ts`).
- Solo `lib.rs` y `commands/` conocen Tauri; los servicios notifican mediante el trait `Notifier` (pruebas:
  `Recorder`).

## Comandos

| Comando | Propósito |
|---|---|
| `system_info` | Versión, sistema operativo, ruta de ajustes, `scanSupported`, `locale` (idioma del sistema) |
| `set_language` | Idioma de los mensajes del backend (errores, avisos, etiquetas): `de`, `en`, `fr`, `es`, `pl`, `ru` |
| `set_window_chrome` | Aplica los colores del esquema al marco de la ventana y muestra la ventana |
| `settings_load`, `settings_save` | Ajustes como un único objeto JSON (`<app-data>/settings.json`, ≤ 1 MiB, atómico) |
| `file_save_text` | Exportación CSV: diálogo nativo de guardado; la ruta nunca proviene del frontend |
| `lan_interfaces` | Interfaces con IPv4: nombre del sistema (`networksetup`), MAC, máscara, puerta de enlace, rango por defecto |
| `lan_scan_start` | `LanScanOptions`: interfaz, subrango (validado), puertos TCP, `extraPorts` (aprendidos), `keep` (ronda en vivo) |
| `lan_scan_stop`, `lan_scan_clear`, `lan_scan_state` | Detener escaneo, limpiar resultados, leer el estado actual |
| `lan_port_scan_start` | Escaneo de puertos de un dispositivo de la lista: `PortScanSpec` (`common` con `top` y `extra`, `all`, `list`) |
| `lan_port_scan_stop`, `lan_port_scan_state` | Detener escaneo de puertos, leer el estado actual |

Evento `lan://state`: el `LanScanState` completo, emitido como máximo cada 120 ms (siempre durante el descubrimiento
para reflejar el progreso). `scanId` aumenta de forma monótona; el frontend descarta estados de escaneos anteriores.

Evento `lan://ports`: el `PortScanState` completo (dispositivo, descripción, completados/total, puertos abiertos), como
máximo cada 150 ms; también lleva su propio `scanId`.

## Ciclo de un escaneo (`services/lan/mod.rs`)

1. **Red**: interfaz configurada en Ajustes; en su defecto, la de la ruta predeterminada (`route -n get default`), o la
   primera disponible. Rango: el subrango elegido (dentro de la subred de la interfaz, ≤ 1024 direcciones,
   `network::check_range`); en caso contrario, toda la red hasta `/22` o el `/24` alrededor de la dirección propia
   (`network::scan_range`). Con `keep` (escaneo en vivo), los dispositivos de la misma red se mantienen y actualizan.
2. **Descubrimiento (2,6 s)**: una tarea envía ICMP Echo a cada dirección (rondas en 0, 800 y 1600 ms; las posteriores
   solo a los equipos silenciosos) y un datagrama UDP al puerto 9 para que el sistema resuelva ARP incluso sin socket
   ICMP. La tarea principal lee las respuestas y consulta la tabla ARP cada 400 ms (macOS: sysctl de enrutamiento en el
   propio proceso, `route_dump.rs`). Cada dispositivo nuevo lanza de inmediato sus consultas de nombres.
3. **Nombres** por dispositivo (máximo 48 simultáneos, 1,5 s cada uno): PTR en el resolver (primer `nameserver` IPv4 de
   `/etc/resolv.conf`, si no la puerta de enlace), PTR por mDNS unicast a `<ip>:5353` y NetBIOS Node Status a
   `<ip>:137`. Prioridad: DNS > mDNS > NetBIOS. Con `ports`: conexión TCP a 22 puertos comunes (`ports.rs`, ≤ 96
   simultáneos, 800 ms), una vez por dispositivo.
4. **IPv6**: ICMPv6 Echo a `ff02::1` desde cada dirección local; después se lee la tabla NDP (el mismo sysctl) y se
   asocian las direcciones mediante la MAC.
5. Fin: fase `done`; `stop` cancela la tarea — los `JoinSet` limpian todas las subtareas y sockets.

## Escaneo de puertos de un dispositivo (`services/lan/portscan.rs`)

Conexión TCP a cada puerto de la lista con 128 workers simultáneos (grupo de workers compartiendo un índice atómico),
700 ms por puerto, sin permisos de administrador. «Los N puertos más comunes» toma los N primeros de `nmap_ports.rs`
(procedentes de `nmap-services` de Nmap, todas las entradas TCP con frecuencia > 0 ordenadas por frecuencia; licencia en
[NOTICE.md](../../NOTICE.md)). Los 65 535 puertos de un dispositivo tardan unos 3,5 minutos. Un nuevo escaneo de puertos
detiene el que esté en curso; al finalizar, los puertos hallados se incorporan a `openPorts` del dispositivo.

ICMP emplea sockets de datagramas (`socket2`, envueltos como `UdpSocket` de Tokio), sin permisos de root en macOS.
macOS devuelve las respuestas IPv4 con cabecera IP, mientras que Linux la omite; `icmp::parse_echo_reply` lee ambos
formatos y reconoce sus propias respuestas por la carga útil.

## Seguridad

- Sin llamadas a shell: `exec::run` solo ejecuta rutas absolutas con lista explícita de argumentos, `LC_ALL=C`,
  `kill_on_drop`, límite de tiempo y tope de 4 MiB de salida. Únicamente se ejecutan `route`, `ifconfig` y
  `networksetup` del sistema.
- Los datos externos (nombres obtenidos de la red) se muestran siempre como texto plano (`textContent`, interpolación de
  Angular); los analizadores DNS y NetBIOS están probados contra paquetes truncados y bucles de punteros.
- La exportación CSV neutraliza fórmulas de hoja de cálculo (antepone `'` antes de `= + - @`).
- CSP sin `unsafe-eval`; la ventana solo tiene permiso para escuchar eventos (`capabilities/default.json`).
- Ninguna consulta a Internet.

## Frontend

- `features/lan/lan-logic.ts`: filas (`DeviceRow`), clave estable (MAC > IPv4 > IPv6), búsqueda, ordenación, textos y
  CSV.
- `features/lan/device-table.ts`: GuiExpert Table; el modelo se crea una vez por conjunto de columnas. Si son los mismos
  dispositivos, `TableApi.updateCells` solo reescribe las celdas modificadas (clase `cell-updated`, destello breve) y la
  celda de marca de tiempo «Modificado»; si entran o salen dispositivos, ejecuta `setRows` + `reSort` + restaura
  selección y foco por clave, y llama a `repaintHard` cuando cambia el número de filas.
- `core/i18n`: `I18n.t()` contiene todos los textos en seis idiomas (`messages.de.ts`, `messages.en.ts`,
  `messages.fr.ts`, `messages.es.ts`, `messages.pl.ts`, `messages.ru.ts`); el idioma procede de los ajustes (`de`, `en`,
  `fr`, `es`, `pl`, `ru`) o de la detección automática del sistema (`system`), y `<html lang>` junto con el backend
  (`set_language`) lo reflejan.
- `features/lan/lan.store.ts`: estado, interfaces, opciones de los ajustes, iniciar/detener/limpiar, bucle en vivo
  (siguiente ronda 5 s después de terminar la anterior) y textos de error.
- `features/lan/port-scan-dialog.ts` + `port-scan-logic.ts`: los N puertos más comunes, todos los puertos o una lista
  propia (con las mismas reglas que Rust); el menú «Escaneo de puertos ▾» con progreso y resultado está en
  `device-detail.ts`.
- `features/lan/scan-setup-dialog.ts` + `scan-setup-logic.ts`: interfaz con nombre, MAC, IP/máscara y puerta de enlace;
  subrango Desde/Hasta con las mismas reglas que Rust y rangos guardados (guardar, eliminar, restablecer).
- Ajustes (`core/settings`): esquema de color, panel de detalles (abierto, ancho), inicio automático, interfaz,
  subrango, rangos guardados, comprobar puertos, tipo de escaneo (único/en vivo), escaneo de puertos (tipo, cantidad,
  lista), puertos aprendidos, idioma, columnas ocultas y vacías, nombres propios y comentarios. `mergeSettings` corrige
  cualquier valor desconocido.
