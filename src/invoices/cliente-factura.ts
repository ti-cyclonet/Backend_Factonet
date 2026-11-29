/**
 * Datos del cliente (adquirente) de una factura de CycloNet, a partir del
 * usuario de Authoriza al que se le factura. El tenant los configura en su
 * app (InOut › Configuración › Datos de facturación) y quedan en BasicData /
 * LegalEntityData / NaturalPersonData. Si no configuró nada, sale lo de
 * siempre: la razón social o el nombre del registro y, como último recurso,
 * el correo de la cuenta.
 */
export interface ClienteFactura {
  cliente: string;
  clienteNit: string;
  clienteTipoPersona: string;
  clienteTipoDocumento: string;
  clienteEmail: string;
  clienteContacto: string;
  clienteTelefono: string;
  clienteEmailContacto: string;
  clienteDireccion: string;
  clienteCiudad: string;
  clienteRegimen: string;
}

const REGIMEN: Record<string, string> = { '48': 'Responsable de IVA', '49': 'No responsable de IVA' };

const unir = (...xs: (string | null | undefined)[]) => xs.map((x) => String(x ?? '').trim()).filter(Boolean).join(' ');

export function clienteDeFactura(user: any): ClienteFactura {
  const basicData = user?.basicData;
  const legal = basicData?.legalEntityData;
  const natural = basicData?.naturalPersonData;
  const tipoPersona = basicData?.strPersonType || '';
  const nombreNatural = natural ? unir(natural.firstName, natural.secondName, natural.firstSurname, natural.secondSurname) : '';
  // Persona natural: su nombre; jurídica (o sin tipo, como antes): la razón social
  const nombre = tipoPersona === 'N' ? nombreNatural || legal?.businessName : legal?.businessName || nombreNatural;
  const telefono = tipoPersona === 'N' ? natural?.phone || legal?.contactPhone : legal?.contactPhone || natural?.phone;

  return {
    cliente: nombre || user?.strUserName || 'N/A',
    clienteNit: basicData?.documentNumber || '',
    clienteTipoPersona: tipoPersona,
    clienteTipoDocumento: basicData?.documentType?.documentType || (tipoPersona === 'J' ? 'NIT' : tipoPersona === 'N' ? 'CC' : ''),
    clienteEmail: user?.strUserName || '',
    clienteContacto: legal?.contactName || (natural ? unir(natural.firstName, natural.firstSurname) : ''),
    clienteTelefono: telefono || '',
    // Correo para recibir facturas; si no lo configuró, el de contacto de la empresa
    clienteEmailContacto: basicData?.billingEmail || legal?.contactEmail || '',
    clienteDireccion: basicData?.billingAddress || '',
    clienteCiudad: basicData?.billingCity || '',
    clienteRegimen: REGIMEN[basicData?.taxRegime] || '',
  };
}
