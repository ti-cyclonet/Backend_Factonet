import { clienteDeFactura } from './cliente-factura';

describe('Datos del cliente en la factura', () => {
  it('usa los datos de facturación que configuró la empresa', () => {
    const c = clienteDeFactura({
      strUserName: 'dueno@faro.co',
      basicData: {
        strPersonType: 'J',
        documentType: { documentType: 'NIT' },
        documentNumber: '890903938-8',
        billingAddress: 'Cra 5 # 10-20', billingCity: 'Cartagena', billingEmail: 'facturas@faro.co', taxRegime: '48',
        legalEntityData: { businessName: 'Restaurante El Faro S.A.S.', contactName: 'Ana Pérez', contactEmail: 'ana@faro.co', contactPhone: '3001234567' },
      },
    });
    expect(c).toEqual({
      cliente: 'Restaurante El Faro S.A.S.',
      clienteNit: '890903938-8',
      clienteTipoPersona: 'J',
      clienteTipoDocumento: 'NIT',
      clienteEmail: 'dueno@faro.co',
      clienteContacto: 'Ana Pérez',
      clienteTelefono: '3001234567',
      clienteEmailContacto: 'facturas@faro.co',
      clienteDireccion: 'Cra 5 # 10-20',
      clienteCiudad: 'Cartagena',
      clienteRegimen: 'Responsable de IVA',
    });
  });

  it('persona natural: su nombre como cliente, no el correo (DF00001)', () => {
    const c = clienteDeFactura({
      strUserName: 'juan@correo.co',
      basicData: {
        strPersonType: 'N', documentType: { documentType: 'CC' }, documentNumber: '1047000111', taxRegime: '49',
        naturalPersonData: { firstName: 'Juan', secondName: 'Carlos', firstSurname: 'Gómez', secondSurname: null, phone: '3009998877' },
      },
    });
    expect(c).toMatchObject({
      cliente: 'Juan Carlos Gómez', clienteTipoDocumento: 'CC', clienteNit: '1047000111', clienteTelefono: '3009998877',
      clienteContacto: 'Juan Gómez', clienteEmailContacto: '', clienteRegimen: 'No responsable de IVA', clienteDireccion: '',
    });
  });

  it('sin datos de empresa ni de persona, se mantiene el correo de la cuenta como respaldo', () => {
    expect(clienteDeFactura({ strUserName: 'cliente@correo.co', basicData: null })).toMatchObject({
      cliente: 'cliente@correo.co', clienteNit: '', clienteTipoDocumento: '', clienteEmail: 'cliente@correo.co', clienteEmailContacto: '',
    });
    expect(clienteDeFactura(undefined).cliente).toBe('N/A');
  });

  it('sin el tipo de documento cargado, lo deduce del tipo de persona (como antes)', () => {
    expect(clienteDeFactura({ basicData: { strPersonType: 'J', documentNumber: '901515884-4', legalEntityData: { businessName: 'X', contactEmail: 'x@x.co' } } }))
      .toMatchObject({ clienteTipoDocumento: 'NIT', clienteEmailContacto: 'x@x.co' });
  });
});
