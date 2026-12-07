# Seguimiento de un documento: cómo saber en qué tramo va

Para: equipo que desarrolla la otra aplicación (la que programa los documentos) y necesita avisar
al usuario que programó cuándo su documento ya terminó el flujo del almacén.

## 1. Idea general

Esta aplicación (almacén) **no guarda un "estado único"** del documento. Guarda una **bandera por cada
paso** en varias tablas `tbl01_api_*` de SQL Server. El tramo en que va un documento se deduce
combinando esas banderas. Otra aplicación que lea la **misma base de datos** puede conocer el avance
sin hablar con esta aplicación.

Conviene saber desde ya:

- El documento se identifica por su **número** (`F009-0656747`), igual en todas las tablas.
- El recorrido **depende de la salida** del documento: **Ventanilla termina antes** que Local y Provincia.
- Hay una columna de texto con el estado (`tbl01_api_documento_estado.estado`), pero **es solo
  descriptiva**. Para decidir en qué tramo va un documento, use las banderas (sección 5).
- Un documento puede **cambiar de salida** o ser **retirado** (anulado) mientras se trabaja (sección 7).

## 2. Recorrido del documento

```
Programar (su aplicación)
   │  crea las filas del documento en las tablas de abajo
   ▼
1 PROGRAMADO ─► 2 IMPRESO ─► 3 EN PICKING ─► 4 POR CHECKING ─► 5 CHECKING HECHO
                 (por zona)    (por zona)      (todas las         │
                                               zonas confirmadas) │
                                    ┌──────────────────────────────┴───────────────┐
                                    ▼                                              ▼
                              VENTANILLA                                   LOCAL / PROVINCIA
                              ► TERMINADO aquí                             6 CHECK DE DESPACHO
                              (el cliente recoge)                                  ▼
                                                                           7 EMBALADO ► TERMINADO
```

| Salida (`despacho`) | Código | El flujo del almacén termina cuando… |
|---|---|---|
| Ventanilla | 1 | se hace el **checking** de almacén |
| Local | 3 | se hace el **embalado** (pasa antes por el check de despacho) |
| Provincia | 4 | se hace el **embalado** (pasa antes por el check de despacho) |

Cada documento pertenece a un almacén: `01` Principal o `08` M&M. M&M trabaja como una sola zona
("Zona única"); el Principal reparte el trabajo en zonas (ver sección 4).

## 3. Quién hace cada paso y qué queda escrito

| # | Paso | Quién / pantalla | Qué se escribe |
|---|---|---|---|
| 1 | Programado | Su aplicación | filas nuevas del documento (`tbl01_api_programar`, impreso, picking, estado `NO COMENSADO`, checking, despacho, embalados) |
| 2 | Hoja de picking impresa | Operario de la zona (pantalla de zona) | `zX_imp = 1` y `zX_usr` (quién imprimió) en `…_documento_impreso`; estado `IMPRESO Zx`; hora de impresión |
| 3 | Picking iniciado | Operario de la zona | `zX_imp = 2`, `zX_pick = 1` y `zX_usr` en `…_documento_piking`; estado `PICKING INICIADO Zx`; hora de picking |
| 3b | Zona confirmada | Operario de la zona | `zX_conf = 1`; `cantidad_conf` sube; estado `ZONA Zx TERMINADA`. Al confirmar la **última** zona: `programar.piking = 1` y estado `PICKING TERMINADO` |
| 4 | Checking de almacén | Pantalla Maestro (Ventanilla, Principal o M&M) | `programar.cheking = 1`; fila en `…_documento_checking` con el usuario; `zX_pick = 2`; estado `CHECKING TERMINADO`; hora de checking |
| 5 | Check de despacho | Pantalla Despacho (solo Local y Provincia) | `despacho_checking.checkeado = 1` y `usr`; estado `CHECK DESPACHO`; hora |
| 6 | Embalado | Pantalla Despacho (solo Local y Provincia) | `despacho_checking.checkeado = 2`; `despacho_embalados.embalado = 1` y `em_usr`; estado `EMBALADO`; hora |

Cada acción se aplica **dentro de una transacción**: o se escriben todas las banderas del paso o
ninguna. Quien lea no verá un paso "a medias".

## 4. Tablas y columnas que importan

Todas se unen por `documento`. Los nombres son los de la base real; no hay índices, y esta
aplicación **no puede modificar su estructura**.

### `tbl01_api_programar` (una fila por documento programado)

| Columna | Significado |
|---|---|
| `documento` | número del documento (clave) |
| `cliente`, `cod_cli` | cliente |
| `ejecutivo`, `nom_ejecutivo` | **quién programó** (código y nombre del usuario). Sirve para decidir a quién se avisa |
| `fecha`, `hora`, `minutos` | cuándo se programó (`hora` y `minutos` son texto: `"9"` y `"5"` sin ceros a la izquierda) |
| `despacho` | salida: **1** Ventanilla, **3** Local, **4** Provincia |
| `almacen` | `'01'` Principal, `'08'` M&M |
| `tip_zona`, `zone1`, `zone2`, `zone3`, `desconocido` | zonas en las que hay artículos (la bandera vale 1 si el documento tiene artículos de esa zona) |
| `piking` | **1** = todas las zonas confirmadas: el documento está listo para el checking |
| `cheking` | **1** = checking de almacén hecho |
| `estado`, `reprogramado` | no los usa esta aplicación (en pruebas siempre `0` y `'N'`) |

### `tbl01_api_almacen_documento_impreso` y `tbl01_api_almacen_documento_piking` (avance por zona)

Cuatro "casillas" fijas: `z1`, `z2`, `z3`, `desconocido`. Solo cuentan las que el documento tiene
marcadas en `programar` (`zone1`, `zone2`, `zone3`, `desconocido` = 1).

| Columna | Valores |
|---|---|
| `zX_imp` | 0 sin imprimir · **1** impresa · 2 el picking ya empezó |
| `zX_pick` | 0 · **1** picking iniciado · 2 el checking ya lo cerró |
| `zX_conf` | 0 · **1** zona confirmada (picking terminado en esa zona) |
| `zX_usr` | quién imprimió (en `…_impreso`) / quién hace el picking (en `…_piking`) |
| `cantidad_pick` / `cantidad_conf` | zonas del documento / zonas ya confirmadas. Sirve de **avance** ("2 de 3 zonas") |

### `tbl01_api_almacen_documento_checking`

`usr` = quién hizo el checking. `ventanilla = 1` o `loca_provincia = 1` indican por qué vía se hizo.
Sin checking, la fila existe con `usr` vacío: **no use su existencia** como señal; use `programar.cheking`.

### `tbl01_api_despacho_checking` y `tbl01_api_despacho_embalados` (solo Local y Provincia)

| Columna | Valores |
|---|---|
| `despacho_checking.checkeado` | 0 pendiente · **1** check de despacho hecho · **2** ya embalado |
| `despacho_checking.usr` | quién hizo el check (usuario o número de trabajador, tal como lo registró la pantalla) |
| `despacho_embalados.embalado` | **1** = embalado (**fin del flujo en Local y Provincia**) |
| `despacho_embalados.em_usr` | quién embaló |
| `despacho_embalados.retirar` | **1** = documento **retirado** (anulado) |
| `despacho_embalados.guia`, `guia_usr` | existen pero **esta aplicación no las usa** |

### `tbl01_api_documento_estado`

`estado` en texto. Valores que escribe el flujo: `NO COMENSADO` (recién programado, tal como lo
escribe el programa que programa), `IMPRESO Z1/Z2/Z3/DESCONOCIDO`, `PICKING INICIADO Zx`,
`ZONA Zx TERMINADA`, `PICKING TERMINADO`, `CHECKING TERMINADO`, `CHECK DESPACHO`, `EMBALADO`,
`RETIRADO`. Es útil para mostrar texto, pero **no es la fuente de verdad**: depende de la última
acción y en la base de pruebas hay casos donde no coincide con las banderas.

### `tbl01_api_documento_tiempos` (horas de cada paso)

Una fila por documento con `hora_imp`, `hora_pick`, `hora_check`, `hora_despachocheck`,
`hora_embalado`. Las horas son **hora local del servidor, sin zona horaria**. Algunos documentos
antiguos (de la versión anterior de la aplicación) tienen **más de una fila**: lea con
`MIN`/`MAX` como hace la consulta de abajo. **No la use para decidir la etapa**, solo para mostrar horas.

## 5. Regla para decidir la etapa

Evalúe en este orden; la primera que se cumple es la etapa actual:

| Etapa | Condición | Qué decirle al usuario (sugerido) |
|---|---|---|
| `RETIRADO` | `despacho_embalados.retirar = 1` | Documento retirado / anulado |
| `TERMINADO` | Ventanilla (`despacho = 1`) y `programar.cheking = 1` | Listo: puede recogerlo en ventanilla |
| `TERMINADO` | Local/Provincia y `despacho_embalados.embalado = 1` | Embalado: sale en los carros de despacho |
| `POR_EMBALAR` | Local/Provincia y `despacho_checking.checkeado = 1` | En despacho: falta embalar |
| `POR_CHECK_DE_DESPACHO` | Local/Provincia y `programar.cheking = 1` | Salió del almacén: falta el check de despacho |
| `POR_CHECKING` | `programar.piking = 1` | Picking terminado: falta el checking |
| `EN_PICKING` | alguna zona con `zX_pick > 0` | Se está armando el pedido |
| `IMPRESO` | alguna zona con `zX_imp > 0` | Ya salió la hoja de picking |
| `PROGRAMADO` | ninguna de las anteriores | Esperando que el almacén lo tome |

El flujo está **cerrado** (`flujo_cerrado = 1`) en `TERMINADO` y `RETIRADO`. Esa es la señal para
"avisar que ya está terminado".

### Consulta lista para usar (solo lectura; probada en la base de pruebas)

Devuelve una fila por documento, con su etapa, quién hizo cada paso y las horas.
Para varios documentos a la vez, cambie el filtro final por `WHERE p.documento IN (...)`.

```sql
SELECT
    p.documento,
    p.cliente,
    p.ejecutivo,                                  -- código de quien programó (ej. V0251)
    p.nom_ejecutivo,                              -- su nombre
    CONVERT(varchar(10), p.fecha, 103) + ' ' + RIGHT('0' + p.hora, 2) + ':' + RIGHT('0' + p.minutos, 2) AS programado_el,
    CASE p.despacho WHEN 1 THEN 'VENTANILLA' WHEN 3 THEN 'LOCAL' WHEN 4 THEN 'PROVINCIA' END AS salida,
    CASE p.almacen  WHEN '01' THEN 'PRINCIPAL' WHEN '08' THEN 'M&M' END AS almacen,
    s.estado AS estado_texto,                     -- solo informativo; la etapa se decide con las banderas
    CASE
        WHEN e.retirar = 1                                              THEN 'RETIRADO'
        WHEN p.despacho = 1  AND p.cheking = 1                          THEN 'TERMINADO'
        WHEN p.despacho <> 1 AND e.embalado = 1                         THEN 'TERMINADO'
        WHEN p.despacho <> 1 AND c.checkeado = 1                        THEN 'POR_EMBALAR'
        WHEN p.despacho <> 1 AND p.cheking = 1                          THEN 'POR_CHECK_DE_DESPACHO'
        WHEN p.piking = 1                                               THEN 'POR_CHECKING'
        WHEN k.z1_pick + k.z2_pick + k.z3_pick + k.desconocido_pick > 0 THEN 'EN_PICKING'
        WHEN i.z1_imp  + i.z2_imp  + i.z3_imp  + i.desconocido_imp  > 0 THEN 'IMPRESO'
        ELSE 'PROGRAMADO'
    END AS etapa,
    CASE WHEN e.retirar = 1 THEN 1
         WHEN p.despacho = 1  AND p.cheking = 1 THEN 1
         WHEN p.despacho <> 1 AND e.embalado = 1 THEN 1
         ELSE 0 END AS flujo_cerrado,
    k.cantidad_conf AS zonas_confirmadas,
    k.cantidad_pick AS zonas_totales,
    ch.usr AS checking_por,
    c.usr  AS check_despacho_por,
    e.em_usr AS embalado_por,
    t.hora_imp, t.hora_pick, t.hora_check, t.hora_despachocheck, t.hora_embalado
FROM tbl01_api_programar p
JOIN tbl01_api_almacen_documento_impreso i ON i.documento = p.documento
JOIN tbl01_api_almacen_documento_piking  k ON k.documento = p.documento
LEFT JOIN tbl01_api_documento_estado           s  ON s.documento  = p.documento
LEFT JOIN tbl01_api_almacen_documento_checking ch ON ch.documento = p.documento
LEFT JOIN tbl01_api_despacho_checking          c  ON c.documento  = p.documento
LEFT JOIN tbl01_api_despacho_embalados         e  ON e.documento  = p.documento
OUTER APPLY (SELECT MIN(hora_imp) AS hora_imp, MAX(hora_pick) AS hora_pick, MAX(hora_check) AS hora_check,
                    MAX(hora_despachocheck) AS hora_despachocheck, MAX(hora_embalado) AS hora_embalado
             FROM tbl01_api_documento_tiempos WHERE documento = p.documento) t
WHERE p.documento = @documento
```

Resultado de ejemplo (documento de la base de pruebas):

```
documento F009-0656747 · salida LOCAL · almacén M&M · programado 26/11/2026 10:09
etapa TERMINADO · flujo_cerrado 1 · zonas 1/1 · estado_texto EMBALADO
checking_por WCRUZ · check_despacho_por 43314416 · embalado_por ANTOVAS
```

## 6. Cómo leerlo sin molestar al almacén

- **Solo lectura.** La otra aplicación no debe escribir en ninguna `tbl01_api_*`: las pantallas del
  almacén verifican estas banderas antes de cada paso y una escritura externa las desordenaría.
- **Consulta periódica.** Los cambios del almacén quedan en la base en menos de un segundo, y no hay
  notificación hacia afuera. Lo razonable es consultar cada **10 a 30 segundos** los documentos aún
  no cerrados (todos juntos, con `IN (...)`, no uno por uno). Estas tablas **no tienen índices** (cada
  consulta las recorre completas), así que conviene no consultar con más frecuencia.
- **Bloqueos.** Las acciones del almacén bloquean la fila del documento durante unos milisegundos.
  Use una lectura normal con un tiempo de espera corto (`SET LOCK_TIMEOUT 5000`) y reintente en el
  siguiente ciclo si da timeout. (Es una recomendación; no se probó con su aplicación.)
- **Horas.** Las columnas `datetime` son hora local del servidor. Algunos drivers (Node/`mssql`) las
  devuelven marcadas como UTC: no les reste ni sume horas.

## 7. Casos especiales

- **Retirado.** Si el documento se anula, el almacén lo retira: `retirar = 1` y estado `RETIRADO`.
  No se borra. La marca es por número de documento: si se vuelve a programar el mismo número,
  sigue retirado. Para el usuario es un estado final distinto de "terminado" (no hay entrega).
- **Cambio de salida.** Un administrador puede cambiar `despacho` (por ejemplo, de Ventanilla a Local)
  **hasta antes del embalado**. Un documento que ya figuraba `TERMINADO` por checking en Ventanilla
  puede **volver** a `POR_CHECK_DE_DESPACHO` al pasarlo a Local. Por eso conviene **recalcular la etapa
  en cada lectura** en vez de guardar "terminado" para siempre, o confirmar el cierre un par de ciclos.
- **Varias zonas (Principal).** Un documento con artículos de Zona 1 y Zona 3 se trabaja en ambas
  pantallas, a la vez y por operarios distintos. Hasta que **todas** estén confirmadas, la etapa es
  `IMPRESO` o `EN_PICKING`. Para mostrar avance parcial use `zonas_confirmadas` / `zonas_totales`.
  Las zonas con operario distinto quedan en `zX_usr`.
- **M&M.** Se trata como una sola zona. Sus documentos pueden traer casillas de zona del Principal
  marcadas (el mapa producto→zona no distingue almacén); la regla de etapa no cambia.
- **Documento reprogramado.** El sistema que programa puede dejar más de una fila del mismo número en
  `tbl01_api_programar`. La aplicación del almacén muestra una; si su aplicación las ve duplicadas, use
  `TOP 1 ... ORDER BY idprogramacion DESC` para quedarse con la más reciente. (En la base de pruebas
  no hay casos: 184 documentos, 184 distintos.)
- **Guía de remisión del ERP.** Es **posterior** al flujo: normalmente se emite cuando el almacén
  termina. No es parte de este seguimiento. Si la quiere como dato adicional, el almacén la busca así
  (solo lectura): `SELECT TOP 1 ndocu FROM mst01gui WHERE cdocu = '51' AND nrefe = @documento AND flag <> '*' ORDER BY fecha DESC`.
  No la use para decidir que el flujo terminó.
- **Historial administrativo.** Los cambios de salida y los retiros (quién, cuándo y por qué motivo)
  se guardan en `registros/administracion.log` del servidor del almacén, **no** en la base. Para
  la otra aplicación basta saber el resultado final (`despacho`, `retirar`).

## 8. Lo que no se debe hacer

- No escribir en las tablas `tbl01_api_*` ni llamar a los procedimientos `jc_documentos_estado_*`.
- No decidir con `estado_texto`, ni con la mera existencia de una fila en `…_documento_checking`,
  `despacho_checking` o `despacho_embalados` (se crean al programar).
- No tratar `tbl01_api_documento_tiempos` como estado.
- No dar por terminado un documento de **Local/Provincia** al hacerse el checking: falta el check de
  despacho y el embalado.

## 9. Si prefiere no leer la base directamente

Esta aplicación hoy **no ofrece una API** para consultar el seguimiento (solo sus pantallas, por
Socket.IO). La pantalla "Buscar documento" arma el mismo recorrido, y la lógica está en
`src/servicios/seguimiento.service.js`. Si la otra aplicación no puede leer la base, se puede agregar
un servicio de solo lectura (por ejemplo `GET /api/documentos/F009-0656747/seguimiento`) que devuelva
la etapa y los pasos ya calculados. Eso **no está construido**: hay que decidirlo.

## Anexo: cuántos documentos hay en cada etapa (base de pruebas, 184 documentos)

| Etapa | Ventanilla | Local | Provincia |
|---|---:|---:|---:|
| PROGRAMADO | 8 | 21 | 13 |
| IMPRESO | 9 | 11 | 11 |
| EN_PICKING | 6 | 11 | 7 |
| POR_CHECKING | 7 | 13 | 3 |
| POR_CHECK_DE_DESPACHO | – | 16 | 3 |
| POR_EMBALAR | – | 10 | 5 |
| TERMINADO | 17 | 11 | 1 |
| RETIRADO | – | 1 | – |
