> [English](README.md) · [Deutsch](README-de.md) · [Français](README-fr.md) · **[Español](README-es.md)** · [Polski](README-pl.md) · [Русский](README-ru.md)

# Network Commander

Un escáner LAN rápido y sencillo para escritorio: con un clic, en pocos segundos aparecen todos los dispositivos de la
red local en una lista — con direcciones IPv4 e IPv6, dirección MAC, fabricante, nombres de host y estado de ping.
Construido con Tauri 2 + Angular 22 + Rust, sin permisos de administrador, sin herramientas externas y sin nube.

## Funciones

- **Escaneo en segundos**: envía ICMP Echo a cada dirección de la red (tres rondas para detectar dispositivos
  silenciosos) mientras consulta en paralelo la tabla ARP del sistema — así también aparecen dispositivos cuyo
  cortafuegos descarta el ping. Una red `/24` tarda unos 4 s.
- **Nombres de tres fuentes**: DNS inverso al router (conoce sus clientes DHCP), mDNS inverso directo al dispositivo
  (Bonjour: iPhones, Macs, Shellys, Sonos …) y NetBIOS (Windows, NAS, Samba) con grupo de trabajo.
- **Fabricante** integrado desde los registros IEEE (MA-L, MA-M, MA-S); las direcciones MAC privadas (aleatorias) se
  indican como tales.
- **IPv6**: ICMPv6 Echo a todos los nodos del enlace (`ff02::1`), la tabla NDP asocia las direcciones a cada
  dispositivo; direcciones locales y globales en columnas separadas. También aparecen dispositivos solo con IPv6.
- **Puertos TCP abiertos** (22 comunes: SSH, HTTP(S), SMB, impresoras, AirPlay, Proxmox …), desactivable.
- **Escaneo de puertos de un dispositivo** en el panel de detalles (`⌘T`, configurar con `⌘G`): los N puertos TCP más
  comunes (clasificación de Nmap), los 65 535 puertos (unos 3,5 minutos) o una lista propia como `80, 443, 1000-1100`,
  con progreso y parada. La aplicación recuerda los puertos abiertos («puertos aprendidos»): cada escaneo los comprueba
  junto a los comunes y «los N más comunes» los incluye automáticamente; pueden olvidarse en Ajustes.
- **Escaneo único o escaneo en vivo** (menú en el botón de inicio): el escaneo en vivo se repite manteniendo la lista;
  solo se actualizan las celdas que cambian con un breve destello y la columna «Modificado» muestra cuándo.
- **Diálogo de escaneo** («Rango»): interfaz con nombre, MAC, IP/máscara y puerta de enlace; subrango Desde/Hasta,
  guardar y reutilizar rangos.
- Columnas al estilo de LanScan: Dirección IPv4, IPv6 local/global, Dirección MAC, Nombre de host, Ping, Fabricante,
  Nombre DNS, Nombre mDNS, Nombre SMB, Dominio SMB, Puertos TCP, Comentarios.
- **Detalles** a la derecha: todas las direcciones y nombres del dispositivo seleccionado, rol (Router, Este equipo) y
  la red escaneada.
- **Nombres propios y comentarios** por dispositivo (guardados por dirección MAC, sobreviven a cambios de DHCP).
- Las columnas vacías en todos los dispositivos se ocultan automáticamente (desactivable).
- **Seis idiomas** (español, inglés, alemán, francés, polaco y ruso): detección automática del idioma del sistema
  (`system`) o selección fija en Ajustes (`de`, `en`, `fr`, `es`, `pl`, `ru`).
- Búsqueda sobre todos los nombres y direcciones, exportación a CSV, selección de columnas, 17 esquemas de color y
  atajos de teclado.
- Escaneo automático al iniciar (desactivable).

Sin un subrango elegido se escanea la red de la interfaz al completo hasta `/22`, y en redes más grandes el `/24`
alrededor de la propia dirección; un subrango tiene como máximo 1024 direcciones.
Todas las consultas permanecen en la red local.

## Plataformas

Por ahora el escaneo funciona en **macOS**. En el primer escaneo macOS solicita el permiso «Red local»; sin él el
sistema no entrega la tabla ARP (faltan entonces direcciones MAC y fabricantes — la aplicación avisa de ello). El
permiso puede concederse después en Ajustes del Sistema → Privacidad y seguridad → Red local. Sin él solo responden el
router y tu propio Mac. Los paquetes compilados localmente llevan firma *ad hoc*: tras cada nueva compilación macOS
vuelve a preguntar.

## Desarrollo

Requisitos: Node ≥ 22, pnpm 12, Rust stable.

| Propósito | Comando |
|---|---|
| Iniciar la aplicación | `pnpm tauri:dev` |
| Solo interfaz en el navegador (sin escaneo) | `pnpm start` |
| Todas las comprobaciones | `pnpm check` |
| Escaneo real como prueba | `cargo test --manifest-path src-tauri/Cargo.toml --lib real_scan -- --ignored --nocapture` |
| Compilar para macOS | `pnpm tauri:build:mac` |

Arquitectura y decisiones: [docs/es/architecture.md](docs/es/architecture.md), esquemas de color: [docs/es/themes.md](docs/es/themes.md), forma de trabajo: [CLAUDE.md](CLAUDE.md).

## Licencia

MIT — para el software de terceros consulta [NOTICE.md](NOTICE.md).
