import pandas as pd
import json
import os
import numpy as np

# ==========================================
# 1. CONFIGURACIÓN DE RUTAS
# ==========================================
RUTA_MAESTRO = r'C:\Users\jesus.hernandezh\IMSS-BIENESTAR\UDD_Técnico - UDD_ABASTO\SALIDAS\Pruebas_SAm\layout_inventario_hospitales_Para_Pruebas.xlsx'
RUTA_COORDENADAS = './data/CLUES_COORD.xlsx'
OUTPUT_DIR = './data/'

COL_MAESTRO = {
    'clues': 'CLUES',
    'hospital': 'Nombre de la unidad',
    'estado': 'Entidad',
    'clave': 'Clave CNIS',
    'desc': 'Descripción',
    'existencia': 'Total existencia en la unidad',
    'cobertura': 'Cobertura'
}

COL_COORD = {
    'clues': 'CLUES',
    'lat': 'LATITUD',
    'lon': 'LONGITUD'
}

def procesar_datos():
    print("🚀 Iniciando procesamiento y limpieza de datos...")

    # A. Leer archivos
    df_maestro = pd.read_excel(RUTA_MAESTRO, sheet_name='CNIS_UNIDAD')
    df_coords = pd.read_excel(RUTA_COORDENADAS, sheet_name='Hoja1')

    # B. Cruce de datos (Merge)
    df_combined = pd.merge(
        df_maestro, 
        df_coords[[COL_COORD['clues'], COL_COORD['lat'], COL_COORD['lon']]], 
        left_on=COL_MAESTRO['clues'], 
        right_on=COL_COORD['clues'], 
        how='inner'
    )

    # ==========================================
    # C. LIMPIEZA ANTICORRUPCIÓN (Evita el error NaN)
    # ==========================================
    # 1. Eliminar hospitales que no tengan coordenadas válidas
    df_combined = df_combined.dropna(subset=[COL_COORD['lat'], COL_COORD['lon']])
    
    # 2. Asegurar que las existencias y cobertura sean números
    #    Existencia sin valor → 0
    #    Cobertura sin valor o con error (#¡NUM!) → -1 (centinela "sin demanda")
    df_combined[COL_MAESTRO['existencia']] = pd.to_numeric(df_combined[COL_MAESTRO['existencia']], errors='coerce').fillna(0)
    df_combined[COL_MAESTRO['cobertura']] = pd.to_numeric(df_combined[COL_MAESTRO['cobertura']], errors='coerce').fillna(-1).round(2)

    # 2. GENERAR HOSPITALES.JSON (Diccionario único por CLUES)
    hospitales = {}
    df_hosp_unicos = df_combined.drop_duplicates(subset=[COL_MAESTRO['clues']])
    
    for _, fila in df_hosp_unicos.iterrows():
        hospitales[fila[COL_MAESTRO['clues']]] = {
            "hospital": str(fila[COL_MAESTRO['hospital']]),
            "estado": str(fila[COL_MAESTRO['estado']]),
            "lat": float(fila[COL_COORD['lat']]),
            "lon": float(fila[COL_COORD['lon']])
        }

    # 3. GENERAR MEDICAMENTOS.JSON (Catálogo Único)
    medicamentos = {}
    df_meds_unicos = df_combined.drop_duplicates(subset=[COL_MAESTRO['clave']])
    for _, fila in df_meds_unicos.iterrows():
        medicamentos[str(fila[COL_MAESTRO['clave']])] = str(fila[COL_MAESTRO['desc']])

    # 4. GENERAR EXISTENCIAS.JSON (Relación hospital-medicamento)
    existencias_list = []
    for _, fila in df_combined.iterrows():
        existencias_list.append({
            "clues": str(fila[COL_MAESTRO['clues']]),
            "clave_cnis": str(fila[COL_MAESTRO['clave']]),
            "existencia": int(fila[COL_MAESTRO['existencia']]),
            "cobertura": float(fila[COL_MAESTRO['cobertura']])
        })

    # E. Guardar archivos [cite: 79, 191]
    if not os.path.exists(OUTPUT_DIR):
        os.makedirs(OUTPUT_DIR)

    with open(f'{OUTPUT_DIR}hospitales.json', 'w', encoding='utf-8') as f:
        json.dump(hospitales, f, indent=2, ensure_ascii=False)
        
    with open(f'{OUTPUT_DIR}medicamentos.json', 'w', encoding='utf-8') as f:
        json.dump(medicamentos, f, indent=2, ensure_ascii=False)
        
    with open(f'{OUTPUT_DIR}existencias.json', 'w', encoding='utf-8') as f:
        json.dump(existencias_list, f, ensure_ascii=False)

    print(f"✅ Proceso completado exitosamente.")
    print(f"Archivos generados en: {os.path.abspath(OUTPUT_DIR)}")

if __name__ == "__main__":
    procesar_datos()