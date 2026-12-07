const {conn} = require('../../conexion/cnn')
/////////espacio para la llamada de los querys
const {pendientes_programador, entregar_factura, seguimiento_programador} = require('../../querys/programador/programador')
////ESPACIO PARA LOS MANEJOS DE ERRORES CON RESPUESTA
const {error_corrector} = require('../error/err1')

/////Contrato nuevo del programador (02/12/2026). La logica y sus porques estan en
/////querys/programador/programador.js; el contrato para el frontend en docs/programador.md.
/////
/////GET  /programador/pendientes?fecha=2026-12-02   (sin fecha: hoy; fecha=todas: los ultimos 15 dias)
/////     facturas y boletas propias de ese dia que se pueden mandar al almacen
/////POST /programador/entregar   {"documento":"F009-0649171"}
/////     la programa: queda en la cola del almacen como 'NO COMENSADO'
/////GET  /programador/seguimiento?fecha=2026-12-02   (sin fecha: los ultimos 16 dias)
/////     en que va dentro del almacen lo que el usuario programo (solo lectura)

async function pendientes(req,res,next){
    try{
        const conexion = await obtenerpromesa_conexion();
        const r = await new Promise((resolve,reject)=>pendientes_programador(resolve,reject,conexion,req.usuario,req.query||{}));
        res.status(200).json(Object.assign({"status":"ok","codigo":0}, r));
    }
    catch(err){
        error_corrector(res,err);
    }
}

async function entregar(req,res,next){
    try{
        const conexion = await obtenerpromesa_conexion();
        const r = await new Promise((resolve,reject)=>entregar_factura(resolve,reject,conexion,req.usuario,req.body||{}));
        res.status(200).json(Object.assign({"status":"ok","codigo":0}, r));
    }
    catch(err){
        error_corrector(res,err);
    }
}

async function seguimiento(req,res,next){
    try{
        const conexion = await obtenerpromesa_conexion();
        const r = await new Promise((resolve,reject)=>seguimiento_programador(resolve,reject,conexion,req.usuario,req.query||{}));
        res.status(200).json(Object.assign({"status":"ok","codigo":0}, r));
    }
    catch(err){
        error_corrector(res,err);
    }
}

function obtenerpromesa_conexion(){ return new Promise((resolve,reject)=>conn(resolve,reject)) }

module.exports={pendientes, entregar, seguimiento}
