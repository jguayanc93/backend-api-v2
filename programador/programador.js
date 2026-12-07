require('dotenv').config();
const {auditar} = require('../funciones/comunes/auditoria')

const express = require('express');
const router = express.Router();
///////ESPACIO PARA FUNCIONES GENERALES SI TUVIERA 0 REQUIERA
const {objevacio} = require('../funciones/objvacio')
//////ESPACIO PARA FUNCIONES DE COMPROBACION PARA LOS QUERYS
const {exigirPermiso} = require('../funciones/comunes/auth')
const {programador_permisos} = require('../funciones/programador/permisos')
const {pendientes, entregar, seguimiento} = require('../funciones/programador/programador')
/////legado de la pantalla anterior
const {despacharxdia} = require('../funciones/programador/despachar')
const {programarfactura} = require('../funciones/programador/programar')
const {despacharxdiaelegido} = require('../funciones/programador/despachardia')

router.use(express.json());

router.get('/',objevacio,programador_permisos)

/////contrato nuevo (02/12/2026): docs/programador.md
router.get('/pendientes',exigirPermiso('programador','entregar'),pendientes)
router.post('/entregar',auditar('programador','entregar'),exigirPermiso('programador','entregar'),entregar)
/////solo lectura de las tablas del programa del almacen: docs/SEGUIMIENTO-DOCUMENTOS.md
router.get('/seguimiento',exigirPermiso('programador','seguimiento'),seguimiento)

/////LEGADO: la pantalla anterior. Se retiran cuando el frontend pase al contrato nuevo.
/////Ahora piden permiso, y /programar usa la misma logica segura que /entregar.
router.post('/despacho',exigirPermiso('programador','entregar'),despacharxdia)
router.post('/programar',auditar('programador','entregar'),exigirPermiso('programador','entregar'),programarfactura)
router.post('/despachoxdia',exigirPermiso('programador','entregar'),despacharxdiaelegido)


module.exports=router
