const {conn} = require('../../conexion/cnn')
/////////espacio para la llamada de los querys
let {entregar_factura} = require('../../querys/programador/programador')
let {programador_refrescar_lista} = require('../../querys/programador/refrescar_programador')
////ESPACIO PARA LOS MANEJOS DE ERRORES CON RESPUESTA
const {error_corrector} = require('../error/err1')

/////LEGADO: POST /programador/programar {"factura":"F009-..."}, de la pantalla anterior.
/////Se retira cuando el frontend pase a POST /programador/entregar.
/////
/////Programa con la misma logica que /entregar (factura propia, sin guia, candado y
/////transaccion; antes aceptaba cualquier numero y podia programarla dos veces) y responde
/////como siempre: la lista de hoy refrescada, en texto JSON con claves numericas.
async function programarfactura(req,res,next) {
    try{
        const conexion = await obtenerpromesa_conexion();
        await new Promise((resolve,reject)=>entregar_factura(resolve,reject,conexion,req.usuario,
                                                              {documento: req.body ? req.body.factura : null}));

        /////si era la ultima del dia la lista queda vacia y la consulta vieja lo trata como
        /////error ("factura con guia"), aunque si se programo: se responde la lista vacia
        const otra = await obtenerpromesa_conexion();
        const lista = await new Promise((resolve,reject)=>programador_refrescar_lista(resolve,reject,otra,req.usuario))
            .catch(motivo=>{ if(motivo === "factura con guia") return {}; throw motivo; });

        res.status(200).json(JSON.stringify(lista));
    }
    catch(err){
        error_corrector(res,err);
    }
}

function obtenerpromesa_conexion(){ return new Promise((resolve,reject)=>conn(resolve,reject)) }

module.exports={programarfactura}
