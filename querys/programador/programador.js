const {Request,TYPES} = require('../../conexion/cadena');
const {SKU_DESCUENTO, normalizarFecha} = require('../../funciones/comunes/constantes');

/////Programador: el vendedor (grupos 20 y 25) entrega al almacen sus facturas y boletas.
/////
/////Programar una factura es dejarla en la cola del almacen. Lo hace el procedimiento
/////jc_programar_documento_tablas, que escribe en tbl01_api_programar y en las tablas del
/////programa externo que sigue la factura dentro del almacen (impreso, picking, checking,
/////despacho, embalado y estado 'NO COMENSADO'). Ese programa es de otro equipo: aqui se
/////le escribe EXACTAMENTE lo mismo que antes, con el mismo procedimiento y los mismos
/////valores, y nunca se lee ni se cambia lo que el hace despues.
/////
/////Lo que cambio frente al programador anterior (revisado en bdnava08 el 02/12/2026):
/////  - solo se programan facturas y boletas PROPIAS (codven_usu), sin anular y sin guia;
/////    antes /programar aceptaba cualquier numero
/////  - un candado por documento (sp_getapplock) y todo en una transaccion: un doble clic
/////    ya no la programa dos veces, y si algo falla no queda programada a medias en las
/////    siete tablas
/////  - los productos que no estan en tbl01_api_almacen_zonas cuentan como zona
/////    'desconocido' (decidido el 02/12/2026). Antes esas lineas se perdian sin aviso, y
/////    si ninguna estaba la factura no se podia programar: en noviembre, 211 de 2602
/////  - en provincia con un segundo transportista (codtra2) se guarda su codigo; antes
/////    quedaba NULL (el nombre si salia bien)
/////  - la hora es la del servidor de base de datos (Lima), no la del servidor de Node
/////
/////Tipo de entrega: solo 1 ventanilla, 3 Lima y 4 provincia. El 6 (ventanilla Piura)
/////queda fuera (decidido el 02/12/2026), igual que en coti a pedido.

const TIPOS_PROGRAMABLES = {1:'ventanilla', 3:'Lima', 4:'provincia'};
/////Almacenes que atiende el programa del almacen: solo 01 Principal y 08 M&M. Las ventas
/////de los demas (06 _PRINCIPAL_B, 12 M&M_B, 15 PIURA, 02 REMATES) son puntuales y se
/////coordinan por oficio y correo (decidido el 02/12/2026): no se programan desde aqui.
const ALMACENES = {'01':'Principal', '08':'M&M'};
const EN_ALMACENES = Object.keys(ALMACENES).map(a=>"'"+a+"'").join(',');
/////cuantos dias hacia atras se pueden ver y programar facturas (decidido el 02/12/2026).
/////Son dias corridos desde la fecha de la factura, sin importar el mes: el 2 de diciembre
/////se programa una del 30 de noviembre, y hasta una del 17. Hay facturas sin guia que
/////siguen pendientes desde hace meses; esas no se mandan al almacen desde aqui.
/////Si cambia, cambiar tambien el texto de "factura fuera de plazo" en err1.js.
const DIAS_PROGRAMAR = 15;
/////cuantos dias hacia atras se ve el seguimiento de lo ya programado, contados desde el
/////dia en que se programo (decidido el 02/12/2026). El almacen suele terminar en uno o
/////dos dias; esto es cuanto siguen a la vista los ya terminados.
const DIAS_SEGUIMIENTO = 16;
const ZONA_DESCONOCIDA = 'desconocido';
const TRANSPORTISTA_PROPIO = 'T0001';
/////lo que escribe jc_programar_documento_tablas en tbl01_api_documento_estado
const ESTADO_INICIAL = 'NO COMENSADO';
const LARGO_TEXTO = 255;     ////los parametros del procedimiento son varchar(255)

/////El transportista que va al almacen, como lo decidia jc_factura_despacho_identificador:
/////en provincia, si hay un segundo transportista distinto de T0001, es ese; si no, codtra.
const CODTRA =
    "(case when f.TipEnt=4 and isnull(f.codtra2,'')<>'' and f.codtra2<>'"+TRANSPORTISTA_PROPIO+"'"+
    " then f.codtra2 else f.codtra end)";

/////una factura esta pendiente de guia si no esta anulada ni tiene guia o nota de despacho
const SIN_GUIA = "f.flag='0' and isnull(f.cdge,'')='' and isnull(f.ndge,'')=''";

function ejecutar(conexion, sql, parametros){
    return new Promise((resolve,reject)=>{
        const consulta = new Request(sql,(err,rowCount,rows)=>{
            if(err) return reject(err);
            resolve(rows||[]);
        });
        (parametros||[]).forEach(p=>consulta.addParameter(p.nombre,p.tipo,p.valor));
        conexion.execSql(consulta);
    });
}
function llamarProcedimiento(conexion, nombre, parametros){
    return new Promise((resolve,reject)=>{
        const consulta = new Request(nombre,(err)=>err?reject(err):resolve());
        (parametros||[]).forEach(p=>consulta.addParameter(p.nombre,p.tipo,p.valor));
        conexion.callProcedure(consulta);
    });
}
function iniciar(conexion){
    return new Promise((res,rej)=>conexion.beginTransaction(e=>e?rej(e):res(),'programar_factura'));
}
function confirmar(conexion){
    return new Promise((res,rej)=>conexion.commitTransaction(e=>e?rej(e):res()));
}
function revertir(conexion){
    /////no se propaga el error del rollback: ya estamos en el camino de fallo
    return new Promise((res)=>conexion.rollbackTransaction(()=>res()));
}

const texto = (v)=>String(v == null ? '' : v).trim();
const corto = (v)=>texto(v).slice(0, LARGO_TEXTO);
const p = (nombre,tipo,valor)=>({nombre,tipo,valor});
const valores = (fila)=>fila.map(c=>typeof c.value === 'string' ? c.value.trim() : c.value);

/////F009-0649171, B007-0011342 y las series viejas (F00-00000030, 008-00018137)
function normalizarDocumento(valor){
    const v = texto(valor).toUpperCase();
    return /^[A-Z0-9]{3,4}-[0-9]{7,8}$/.test(v) ? v : null;
}

/////AAAA-MM-DD que ademas exista en el calendario (2026-02-31 no)
function fechaValida(valor){
    const compacta = normalizarFecha(valor);
    if(!compacta) return null;
    const d = new Date(Date.UTC(+compacta.slice(0,4), +compacta.slice(4,6)-1, +compacta.slice(6,8)));
    if(d.getUTCFullYear() !== +compacta.slice(0,4) || d.getUTCMonth() !== +compacta.slice(4,6)-1 ||
       d.getUTCDate() !== +compacta.slice(6,8)) return null;
    return valor.trim();
}

/////hoy y el primer dia permitido, segun el reloj del servidor de base de datos
async function ventana(conexion, dias){
    const f = valores((await ejecutar(conexion,
        "select convert(varchar(10),getdate(),120),"+
        " convert(varchar(10),dateadd(day,-"+Number(dias)+",cast(getdate() as date)),120)"))[0]);
    return {hoy:f[0], desde:f[1]};
}

/////////////////////////////////////////////////////////////////////////////////////////
/////GET /programador/pendientes?fecha=AAAA-MM-DD
/////Facturas y boletas propias de ese dia (por defecto hoy) que se pueden programar.
/////Con fecha=todas, las de todo el plazo (desde..hoy) en una sola lista: lo pidio el
/////frontend el 04/12/2026 para no abrir dia por dia (docs/respuesta-programador.md).

const TODAS = 'todas';
const PENDIENTES =
    "select rtrim(f.cdocu), rtrim(f.ndocu), convert(varchar(10),f.fecha,120),"+
    " convert(varchar(16),f.FecReg,120), rtrim(f.codcli), rtrim(f.nomcli), f.TipEnt,"+
    " rtrim(isnull("+CODTRA+",'')), rtrim(isnull(t.nomtra,'')), rtrim(isnull(f.CodAlm,'')),"+
    " rtrim(f.mone), f.totn"+
    " from mst01fac f left join tbl01tra t on t.codtra="+CODTRA+
    " where f.cdocu in ('01','03') and f.codven_usu=@codven and "+SIN_GUIA+
    " and f.fecha>=convert(date,@desde,112) and f.fecha<dateadd(day,1,convert(date,@hasta,112))"+
    " and f.TipEnt in ("+Object.keys(TIPOS_PROGRAMABLES).join(',')+")"+
    " and f.CodAlm in ("+EN_ALMACENES+")"+
    " and not exists (select 1 from tbl01_api_programar p where p.documento=f.ndocu)"+
    /////que tenga algo que recoger: una factura con solo el flete daria "factura sin productos"
    " and exists (select 1 from dtl01fac d where d.cdocu=f.cdocu and d.ndocu=f.ndocu"+
    " and d.codi<>@flete and rtrim(d.codi)<>'')"+
    " order by f.FecReg desc, f.ndocu desc";

let pendientes_programador = async (resolve,reject,conexion,galleta,consulta)=>{
    const codven = galleta ? texto(galleta.codigo) : '';
    if(!codven){ conexion.close(); return reject("falsa galleta"); }

    const escrita = consulta && consulta.fecha != null ? texto(consulta.fecha) : '';
    const todas = escrita.toLowerCase() === TODAS;
    const pedida = todas || escrita === '' ? '' : fechaValida(escrita);
    if(pedida === null){ conexion.close(); return reject("fecha invalida"); }

    try{
        const v = await ventana(conexion, DIAS_PROGRAMAR);
        const dia = pedida || v.hoy;
        /////fechas AAAA-MM-DD: se comparan bien como texto
        if(dia > v.hoy || dia < v.desde){ conexion.close(); return reject("fecha fuera de rango"); }

        const filas = (await ejecutar(conexion, PENDIENTES, [
            p('codven',TYPES.VarChar,codven),
            p('desde',TYPES.VarChar,(todas ? v.desde : dia).replace(/-/g,'')),
            p('hasta',TYPES.VarChar,dia.replace(/-/g,'')),
            p('flete',TYPES.VarChar,SKU_DESCUENTO)
        ])).map(valores);
        conexion.close();

        resolve({
            /////null con fecha=todas, como el seguimiento sin fecha
            fecha: todas ? null : dia,
            desde: v.desde,
            hasta: v.hoy,
            data: filas.map(f=>({
                documento: f[1],
                tipo: f[0] === '03' ? 'boleta' : 'factura',
                fecha: f[2],
                registro: f[3],
                cliente: {codcli:f[4], nomcli:f[5]},
                entrega: {tipent:Number(f[6]), nombre:TIPOS_PROGRAMABLES[f[6]]},
                transportista: {codtra:f[7], nombre:f[8]},
                almacen: {codigo: f[9], nombre: ALMACENES[f[9]] || null},
                moneda: f[10],
                total: Number(f[11])
            }))
        });
    }
    catch(err){
        console.error("[pendientes_programador]",err);
        conexion.close();
        reject("error query");
    }
}

/////////////////////////////////////////////////////////////////////////////////////////
/////POST /programador/entregar {"documento":"F009-0649171"}

/////La factura con todo lo que necesita el almacen. Lo mismo que devolvia
/////jc_factura_despacho_identificador, pero con left join: el procedimiento perdia la
/////factura si faltaba el vendedor, el transportista o el departamento del cliente (en
/////noviembre no paso ninguna vez, pero no hay por que rechazarla por eso).
const FACTURA =
    "select top 1 rtrim(f.cdocu), rtrim(f.ndocu), rtrim(isnull(f.flag,'')), rtrim(isnull(f.cdge,'')),"+
    " rtrim(isnull(f.ndge,'')), f.TipEnt, datediff(day, cast(f.fecha as date), cast(getdate() as date)),"+
    " rtrim(f.codcli), rtrim(f.nomcli), rtrim(isnull(f.CodAlm,'')), rtrim(f.codven_usu),"+
    " rtrim(isnull(v.nomven,'')), rtrim(isnull(f.dirent,'')), rtrim(isnull("+CODTRA+",'')),"+
    " rtrim(isnull(t.nomtra,'')), rtrim(isnull(d.nomdep,'')), rtrim(isnull(pr.nompro,'')),"+
    " datepart(hour,getdate()), datepart(minute,getdate()), convert(varchar(10),getdate(),120)"+
    " from mst01fac f"+
    " left join tbl01ven v on v.codven=f.codven_usu"+
    " left join tbl01tra t on t.codtra="+CODTRA+
    " left join mst01cli c on c.codcli=f.codcli"+
    " left join tbl01dep d on d.coddep=c.coddep and d.codpai=c.codpai"+
    " left join tbl01pro pr on pr.codpro=c.codpro and pr.coddep=c.coddep and pr.codpai=c.codpai"+
    " where f.cdocu in ('01','03') and f.ndocu=@doc and f.codven_usu=@codven"+
    " order by f.cdocu";

/////Zonas del almacen de sus productos. El flete (SKU_DESCUENTO) no se recoge. Un producto
/////que no esta en la tabla de zonas, o que esta con la zona vacia, va a 'desconocido'.
const ZONAS =
    "select case when z.codi is null or rtrim(isnull(z.zona,''))='' then '"+ZONA_DESCONOCIDA+"'"+
    " else rtrim(z.zona) end, count(*)"+
    " from dtl01fac d left join tbl01_api_almacen_zonas z on z.codi=d.codi"+
    " where d.cdocu=@cdocu and d.ndocu=@doc and d.codi<>@flete and rtrim(d.codi)<>''"+
    " group by case when z.codi is null or rtrim(isnull(z.zona,''))='' then '"+ZONA_DESCONOCIDA+"'"+
    " else rtrim(z.zona) end";

function porQueNoSePuede(fac){
    if(fac.flag === '*') return "factura anulada";
    if(fac.flag !== '0' || fac.cdge !== '' || fac.ndge !== '') return "factura con guia";
    if(!TIPOS_PROGRAMABLES[fac.tipent]) return "entrega no programable";
    if(!ALMACENES[fac.codalm]) return "almacen no programable";
    return null;
}

/////el orden que ya usaba tbl01_api_programar.tip_zona: 'desconocido' primero y despues
/////Z1, Z2, Z3 (ej. "desconocido,Z2")
function ordenarZonas(zonas){
    return zonas.sort((a,b)=>{
        if(a === b) return 0;
        if(a === ZONA_DESCONOCIDA) return -1;
        if(b === ZONA_DESCONOCIDA) return 1;
        return a < b ? -1 : 1;
    });
}

let entregar_factura = async (resolve,reject,conexion,galleta,cuerpo)=>{
    const codven = galleta ? texto(galleta.codigo) : '';
    const documento = normalizarDocumento(cuerpo ? cuerpo.documento : null);

    if(!codven){ conexion.close(); return reject("falsa galleta"); }
    if(!documento){ conexion.close(); return reject("factura invalida"); }

    let abierta = false;
    const salir = async (motivo)=>{
        if(abierta){ await revertir(conexion); abierta = false; }
        conexion.close();
        reject(motivo);
    };

    try{
        await iniciar(conexion);
        abierta = true;

        /////1) candado por documento hasta el fin de la transaccion: dos programaciones a
        /////la vez de la misma factura esperan una a la otra, y la segunda ya la encuentra
        /////programada. No bloquea tablas: el programa del almacen no lo nota.
        const candado = valores((await ejecutar(conexion,
            "declare @r int; exec @r = sp_getapplock @Resource=@recurso, @LockMode='Exclusive',"+
            " @LockOwner='Transaction', @LockTimeout=10000; select @r;",
            [p('recurso',TYPES.VarChar,'programador:'+documento)]))[0])[0];
        if(Number(candado) < 0){
            console.error("[entregar_factura] sin candado para",documento,candado);
            return salir("error query");
        }

        /////2) la factura: existir, ser suya, estar viva, sin guia y con un tipo de entrega
        /////que se programe
        const fila = (await ejecutar(conexion, FACTURA, [
            p('doc',TYPES.VarChar,documento),
            p('codven',TYPES.VarChar,codven)
        ]))[0];
        if(!fila) return salir("factura desconocida");
        const f = valores(fila);
        const fac = {
            cdocu:f[0], ndocu:f[1], flag:f[2], cdge:f[3], ndge:f[4], tipent:Number(f[5]),
            antiguedad:Number(f[6]), codcli:f[7], nomcli:f[8], codalm:f[9], codven:f[10],
            nomven:f[11], dirent:f[12], codtra:f[13], nomtra:f[14], nomdep:f[15], nompro:f[16],
            hora:Number(f[17]), minutos:Number(f[18]), hoy:f[19]
        };
        const negativa = porQueNoSePuede(fac);
        if(negativa) return salir(negativa);

        /////3) que no este programada ya
        const ya = await ejecutar(conexion,
            "select top 1 1 from tbl01_api_programar where documento=@doc",
            [p('doc',TYPES.VarChar,fac.ndocu)]);
        if(ya.length) return salir("factura ya programada");
        /////el plazo va despues: a una ya programada se le dice eso, aunque sea vieja
        if(fac.antiguedad > DIAS_PROGRAMAR) return salir("factura fuera de plazo");

        /////4) las zonas de sus productos
        const grupos = (await ejecutar(conexion, ZONAS, [
            p('cdocu',TYPES.VarChar,fac.cdocu),
            p('doc',TYPES.VarChar,fac.ndocu),
            p('flete',TYPES.VarChar,SKU_DESCUENTO)
        ])).map(valores);
        if(!grupos.length) return salir("factura sin productos");
        const zonas = ordenarZonas(grupos.map(g=>g[0]));
        /////lineas que el almacen tendra que ubicar sin zona
        const sinZona = grupos.filter(g=>g[0]===ZONA_DESCONOCIDA).reduce((s,g)=>s+Number(g[1]||0),0);
        const tiene = (z)=>zonas.includes(z) ? 1 : 0;

        /////5) a la cola del almacen, con los mismos valores que antes. La hora va sin
        /////ceros a la izquierda ("9", "5"), como la guardaba el programador anterior.
        await llamarProcedimiento(conexion, "jc_programar_documento_tablas", [
            p('documento',TYPES.VarChar,fac.ndocu),
            p('hora',TYPES.VarChar,String(fac.hora)),
            p('estado',TYPES.Int,0),
            p('cliente',TYPES.VarChar,corto(fac.nomcli)),
            p('despacho',TYPES.Int,fac.tipent),
            p('ejecutivo',TYPES.VarChar,corto(fac.codven)),
            p('minutos',TYPES.VarChar,String(fac.minutos)),
            p('reprogramado',TYPES.VarChar,'N'),
            p('piking',TYPES.Int,0),
            p('cheking',TYPES.Int,0),
            p('cantzone',TYPES.Int,zonas.length),
            p('destino',TYPES.VarChar,corto(fac.dirent)),
            p('almacen',TYPES.VarChar,corto(fac.codalm)),
            p('nom_ejecutivo',TYPES.VarChar,corto(fac.nomven)),
            p('cod_cli',TYPES.VarChar,corto(fac.codcli)),
            p('codtra',TYPES.VarChar,corto(fac.codtra)),
            p('nomtra',TYPES.VarChar,corto(fac.nomtra)),
            p('nomdep',TYPES.VarChar,corto(fac.nomdep)),
            p('nompro',TYPES.VarChar,corto(fac.nompro)),
            p('zonas',TYPES.VarChar,corto(zonas.join(','))),
            p('zone1',TYPES.Int,tiene('Z1')),
            p('zone2',TYPES.Int,tiene('Z2')),
            p('zone3',TYPES.Int,tiene('Z3')),
            p('desconocido',TYPES.Int,tiene(ZONA_DESCONOCIDA))
        ]);

        /////6) control: una sola programacion de este documento
        const control = valores((await ejecutar(conexion,
            "select count(*) from tbl01_api_programar where documento=@doc",
            [p('doc',TYPES.VarChar,fac.ndocu)]))[0])[0];
        if(Number(control) !== 1){
            console.error("[entregar_factura] control fallido",fac.ndocu,control);
            return salir("error query");
        }

        await confirmar(conexion); abierta = false;
        conexion.close();
        /////que su seguimiento la muestre ya, sin esperar a que venza lo guardado
        olvidarSeguimiento(codven);
        resolve({
            documento: fac.ndocu,
            tipo: fac.cdocu === '03' ? 'boleta' : 'factura',
            programado: {
                fecha: fac.hoy,
                hora: String(fac.hora).padStart(2,'0')+':'+String(fac.minutos).padStart(2,'0'),
                estado: ESTADO_INICIAL
            },
            cliente: {codcli:fac.codcli, nomcli:fac.nomcli},
            entrega: {tipent:fac.tipent, nombre:TIPOS_PROGRAMABLES[fac.tipent]},
            transportista: {codtra:fac.codtra, nombre:fac.nomtra},
            almacen: {codigo:fac.codalm, nombre:ALMACENES[fac.codalm] || null},
            zonas: zonas,
            lineas_sin_zona: sinZona
        });
    }
    catch(err){
        console.error("[entregar_factura]",err);
        if(abierta) await revertir(conexion);
        conexion.close();
        reject("error query");
    }
}

/////////////////////////////////////////////////////////////////////////////////////////
/////GET /programador/seguimiento?fecha=AAAA-MM-DD
/////En que va dentro del almacen cada documento que el usuario programo: el dia pedido, o
/////sin fecha los ultimos DIAS_SEGUIMIENTO dias.
/////
/////Las reglas son las del documento del equipo del almacen (docs/SEGUIMIENTO-DOCUMENTOS.md,
/////revisado en bdnava08 el 02/12/2026):
/////  - SOLO LECTURA. Sus pantallas revisan estas banderas antes de cada paso; aqui nunca se
/////    escribe en una tbl01_api_* ni se llama a jc_documentos_estado_*.
/////  - La etapa se decide con las banderas, no con el texto de tbl01_api_documento_estado
/////    (no siempre coincide) ni con que exista una fila (se crean todas al programar).
/////  - Se recalcula en cada lectura: un administrador puede cambiar la salida (ventanilla a
/////    Lima) hasta antes del embalado, y un documento 'terminado' puede volver atras.
/////  - Las tablas no tienen indices: cada lectura las recorre enteras. Por eso una sola
/////    consulta para todos los documentos del usuario, y lo leido se guarda GUARDAR_MS por
/////    usuario: aunque la pantalla pregunte mas seguido, la base no.
/////  - Sus acciones bloquean la fila unos milisegundos. Se espera hasta ESPERA_BLOQUEO_MS;
/////    si no alcanza, 'almacen ocupado' y la pantalla reintenta en la siguiente vuelta. El
/////    reset del pool devuelve LOCK_TIMEOUT a -1 (probado), no se queda en la conexion.
/////
/////Quien imprimio, hizo el checking o embalo (usuarios y DNI del almacen) no se devuelve:
/////al vendedor no le hace falta.

const ESPERA_BLOQUEO_MS = 5000;
const GUARDAR_MS = 15000;

/////en el orden en que se evaluan: la primera que se cumple es la etapa actual
const ETAPAS = {
    RETIRADO:              'Documento retirado o anulado en el almacen',
    TERMINADO:             null,   ////depende de la salida, ver descripcionDe
    POR_EMBALAR:           'En despacho: falta embalar',
    POR_CHECK_DE_DESPACHO: 'Salio del almacen: falta el check de despacho',
    POR_CHECKING:          'Picking terminado: falta el checking',
    EN_PICKING:            'Se esta armando el pedido',
    IMPRESO:               'Ya salio la hoja de picking',
    PROGRAMADO:            'Esperando que el almacen lo tome'
};
const VENTANILLA = 1;

function etapaDe(d){
    const ventanilla = d.despacho === VENTANILLA;
    if(d.retirar === 1) return 'RETIRADO';
    /////ventanilla termina con el checking; Lima y provincia con el embalado
    if(ventanilla && d.cheking === 1) return 'TERMINADO';
    if(!ventanilla && d.embalado === 1) return 'TERMINADO';
    if(!ventanilla && d.checkeado === 1) return 'POR_EMBALAR';
    if(!ventanilla && d.cheking === 1) return 'POR_CHECK_DE_DESPACHO';
    if(d.piking === 1) return 'POR_CHECKING';
    if(d.pick > 0) return 'EN_PICKING';
    if(d.impreso > 0) return 'IMPRESO';
    return 'PROGRAMADO';
}
function descripcionDe(etapa, despacho){
    if(etapa !== 'TERMINADO') return ETAPAS[etapa];
    return despacho === VENTANILLA ? 'Listo: puede recogerlo en ventanilla'
                                   : 'Embalado: sale en los carros de despacho';
}

/////Una fila por documento. tbl01_api_programar podria tener el mismo numero mas de una
/////vez (lo avisa el almacen; en bdnava08 no hay ninguno): se toma la programacion mas
/////reciente, y las demas tablas se juntan por documento para no multiplicar filas.
/////Las horas son hora local del servidor y se dan como texto, para que el driver no las
/////corra como si fueran UTC.
const MIOS =
    "with mios as (select documento, fecha, hora, minutos, despacho, almacen, cod_cli, cliente,"+
    " piking, cheking, row_number() over (partition by documento order by idprogramacion desc) n"+
    " from tbl01_api_programar where ejecutivo=@codven"+
    " and fecha>=convert(date,@desde,112) and fecha<dateadd(day,1,convert(date,@hasta,112)))";
const DE_MIOS = " where documento in (select documento from mios) group by documento";
const SEGUIMIENTO =
    "set lock_timeout "+ESPERA_BLOQUEO_MS+"; "+MIOS+
    " select rtrim(p.documento), convert(varchar(10),p.fecha,120), rtrim(isnull(p.hora,'')),"+
    " rtrim(isnull(p.minutos,'')), p.despacho, rtrim(isnull(p.almacen,'')), rtrim(isnull(p.cod_cli,'')),"+
    " rtrim(isnull(p.cliente,'')), isnull(p.piking,0), isnull(p.cheking,0),"+
    " isnull(i.impreso,0), isnull(k.pick,0), isnull(k.confirmadas,0), isnull(k.totales,0),"+
    " isnull(c.checkeado,0), isnull(e.embalado,0), isnull(e.retirar,0),"+
    " convert(varchar(16),t.hora_imp,120), convert(varchar(16),t.hora_pick,120),"+
    " convert(varchar(16),t.hora_check,120), convert(varchar(16),t.hora_despachocheck,120),"+
    " convert(varchar(16),t.hora_embalado,120)"+
    " from mios p"+
    " left join (select documento, max(isnull(z1_imp,0)+isnull(z2_imp,0)+isnull(z3_imp,0)+isnull(desconocido_imp,0)) impreso"+
    "   from tbl01_api_almacen_documento_impreso"+DE_MIOS+") i on i.documento=p.documento"+
    " left join (select documento, max(isnull(z1_pick,0)+isnull(z2_pick,0)+isnull(z3_pick,0)+isnull(desconocido_pick,0)) pick,"+
    "   max(isnull(cantidad_conf,0)) confirmadas, max(isnull(cantidad_pick,0)) totales"+
    "   from tbl01_api_almacen_documento_piking"+DE_MIOS+") k on k.documento=p.documento"+
    " left join (select documento, max(isnull(checkeado,0)) checkeado"+
    "   from tbl01_api_despacho_checking"+DE_MIOS+") c on c.documento=p.documento"+
    " left join (select documento, max(isnull(embalado,0)) embalado, max(isnull(retirar,0)) retirar"+
    "   from tbl01_api_despacho_embalados"+DE_MIOS+") e on e.documento=p.documento"+
    " left join (select documento, min(hora_imp) hora_imp, max(hora_pick) hora_pick, max(hora_check) hora_check,"+
    "   max(hora_despachocheck) hora_despachocheck, max(hora_embalado) hora_embalado"+
    "   from tbl01_api_documento_tiempos"+DE_MIOS+") t on t.documento=p.documento"+
    " where p.n=1";

/////lo leido por usuario y pedido, para no recorrer las tablas del almacen en cada vuelta
const guardado = new Map();
function recordar(clave, valor){
    const ahora = Date.now();
    for(const [k,v] of guardado) if(v.vence <= ahora) guardado.delete(k);
    guardado.set(clave, {valor, vence: ahora + GUARDAR_MS});
}
function recordado(clave){
    const g = guardado.get(clave);
    return g && g.vence > Date.now() ? g.valor : null;
}
function olvidarSeguimiento(codven){
    for(const k of guardado.keys()) if(k.startsWith(codven+'|')) guardado.delete(k);
}

const hhmm = (h,m)=> h === '' ? '' : h.padStart(2,'0')+':'+(m||'0').padStart(2,'0');

let seguimiento_programador = async (resolve,reject,conexion,galleta,consulta)=>{
    const codven = galleta ? texto(galleta.codigo) : '';
    if(!codven){ conexion.close(); return reject("falsa galleta"); }

    /////fecha=todas es lo mismo que sin fecha, igual que en pendientes
    const escrita = consulta && consulta.fecha != null ? texto(consulta.fecha) : '';
    const pedida = escrita === '' || escrita.toLowerCase() === TODAS ? '' : fechaValida(escrita);
    if(pedida === null){ conexion.close(); return reject("fecha invalida"); }

    try{
        const v = await ventana(conexion, DIAS_SEGUIMIENTO);
        if(pedida && (pedida > v.hoy || pedida < v.desde)){ conexion.close(); return reject("fecha fuera de rango"); }

        const clave = codven+'|'+v.hoy+'|'+(pedida||'');
        const ya = recordado(clave);
        if(ya){ conexion.close(); return resolve(ya); }

        const filas = (await ejecutar(conexion, SEGUIMIENTO, [
            p('codven',TYPES.VarChar,codven),
            p('desde',TYPES.VarChar,(pedida||v.desde).replace(/-/g,'')),
            p('hasta',TYPES.VarChar,(pedida||v.hoy).replace(/-/g,''))
        ])).map(valores);
        conexion.close();

        const data = filas.map(f=>{
            const d = {despacho:Number(f[4]), piking:Number(f[8]), cheking:Number(f[9]),
                       impreso:Number(f[10]), pick:Number(f[11]), checkeado:Number(f[14]),
                       embalado:Number(f[15]), retirar:Number(f[16])};
            const etapa = etapaDe(d);
            return {
                documento: f[0],
                programado: {fecha: f[1], hora: hhmm(f[2], f[3])},
                cliente: {codcli: f[6], nomcli: f[7]},
                entrega: {tipent: d.despacho, nombre: TIPOS_PROGRAMABLES[d.despacho] || null},
                almacen: {codigo: f[5], nombre: ALMACENES[f[5]] || null},
                etapa: etapa,
                descripcion: descripcionDe(etapa, d.despacho),
                cerrado: etapa === 'TERMINADO' || etapa === 'RETIRADO',
                zonas: {confirmadas: Number(f[12]), total: Number(f[13])},
                horas: {impreso: f[17], picking: f[18], checking: f[19], check_despacho: f[20], embalado: f[21]}
            };
        }).sort((a,b)=>{
            const x = a.programado.fecha+' '+a.programado.hora, y = b.programado.fecha+' '+b.programado.hora;
            return x < y ? 1 : x > y ? -1 : (a.documento < b.documento ? 1 : -1);
        });

        const r = {
            fecha: pedida || null,
            desde: v.desde,
            hasta: v.hoy,
            resumen: {
                en_curso: data.filter(d=>!d.cerrado).length,
                terminados: data.filter(d=>d.etapa==='TERMINADO').length,
                retirados: data.filter(d=>d.etapa==='RETIRADO').length
            },
            data: data
        };
        recordar(clave, r);
        resolve(r);
    }
    catch(err){
        conexion.close();
        /////1222: el almacen tenia la fila bloqueada mas de ESPERA_BLOQUEO_MS
        if(err && err.number === 1222) return reject("almacen ocupado");
        console.error("[seguimiento_programador]",err);
        reject("error query");
    }
}

module.exports={pendientes_programador, entregar_factura, seguimiento_programador, DIAS_PROGRAMAR, DIAS_SEGUIMIENTO};
